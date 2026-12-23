"""Providers: the only code that talks to a model API.

BedrockProvider        boto3 "bedrock-runtime" client, Converse API.
                       Converse has one request shape for every Bedrock model
                       (gpt-oss, Claude, Llama, Nova...), so switching model is a
                       config change, not a code change.
OpenAICompatProvider   httpx POST to /chat/completions: Ollama on the Mac,
                       vLLM on a GPU server, or any OpenAI-compatible API.

Both raise ProviderError(retryable=...) so the gateway can decide:
retry the same model, or move to the next one.
"""
from typing import Protocol

import httpx

from app.llm.types import ChatTurn, Message, ProviderError, ProviderResult


class Provider(Protocol):
    name: str

    def complete(self, model: str, system: str | None, messages: list[Message], *,
                 max_tokens: int, temperature: float) -> ProviderResult: ...


# ----------------------------------------------------------------------------- Bedrock
# Errors where waiting and trying again can succeed. Everything else
# (ValidationException, AccessDeniedException, ResourceNotFoundException...) won't.
BEDROCK_RETRYABLE = {"ThrottlingException", "ServiceUnavailableException", "InternalServerException",
                     "ModelNotReadyException", "ModelTimeoutException", "ServiceQuotaExceededException"}


class BedrockProvider:
    name = "bedrock"

    def __init__(self, *, profile: str | None, region: str, timeout_s: float, client=None):
        self.profile, self.region, self.timeout_s = profile, region, timeout_s
        self._client = client               # tests pass a fake; otherwise built on first use

    @property
    def client(self):
        # Built lazily, so the app (and the tests) start fine on a machine without AWS set up.
        if self._client is None:
            import boto3
            from botocore.config import Config
            from botocore.exceptions import ProfileNotFound
            try:
                # boto3 finds credentials itself: the named profile on a laptop, the IAM role on a server.
                session = boto3.Session(profile_name=self.profile or None, region_name=self.region)
            except ProfileNotFound:
                raise ProviderError(f"bedrock: AWS profile '{self.profile}' not found "
                                    f"(run: aws configure --profile {self.profile})", retryable=False) from None
            self._client = session.client("bedrock-runtime", config=Config(
                read_timeout=self.timeout_s, connect_timeout=5,
                retries={"max_attempts": 1, "mode": "standard"},   # retries are done by OUR gateway, visibly
            ))
        return self._client

    def complete(self, model, system, messages, *, max_tokens, temperature) -> ProviderResult:
        from botocore.exceptions import (BotoCoreError, ClientError, ConnectionError as BotoConnectionError,
                                         NoCredentialsError, ReadTimeoutError)
        request = {
            "modelId": model,
            "messages": [{"role": m.role, "content": [{"text": m.content}]} for m in messages],
            "inferenceConfig": {"maxTokens": max_tokens, "temperature": temperature},
        }
        if system:
            request["system"] = [{"text": system}]
        client = self.client                     # may raise ProviderError (missing profile)
        try:
            resp = client.converse(**request)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "ClientError")
            raise ProviderError(f"bedrock {code}: {exc.response.get('Error', {}).get('Message', '')[:200]}",
                                retryable=code in BEDROCK_RETRYABLE) from None
        except NoCredentialsError:
            raise ProviderError("bedrock: no AWS credentials (run: aws configure --profile shipmantra)",
                                retryable=False) from None
        except (ReadTimeoutError, BotoConnectionError) as exc:
            raise ProviderError(f"bedrock network: {type(exc).__name__}", retryable=True) from None
        except BotoCoreError as exc:
            raise ProviderError(f"bedrock: {type(exc).__name__}", retryable=False) from None

        return self._result(resp)

    def chat(self, model, system, messages: list[dict], *, tools: list[dict] | None, max_tokens, temperature):
        """One Converse turn with tools. `messages` are Converse messages (content blocks: text,
        toolUse, toolResult). Returns the assistant message's blocks, minus reasoning blocks."""
        from botocore.exceptions import (BotoCoreError, ClientError, ConnectionError as BotoConnectionError,
                                         NoCredentialsError, ReadTimeoutError)
        request = {"modelId": model, "messages": messages,
                   "inferenceConfig": {"maxTokens": max_tokens, "temperature": temperature}}
        if system:
            request["system"] = [{"text": system}]
        if tools:
            request["toolConfig"] = {"tools": tools, "toolChoice": {"auto": {}}}
        client = self.client
        try:
            resp = client.converse(**request)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "ClientError")
            raise ProviderError(f"bedrock {code}: {exc.response.get('Error', {}).get('Message', '')[:200]}",
                                retryable=code in BEDROCK_RETRYABLE) from None
        except NoCredentialsError:
            raise ProviderError("bedrock: no AWS credentials", retryable=False) from None
        except (ReadTimeoutError, BotoConnectionError) as exc:
            raise ProviderError(f"bedrock network: {type(exc).__name__}", retryable=True) from None
        except BotoCoreError as exc:
            raise ProviderError(f"bedrock: {type(exc).__name__}", retryable=False) from None
        blocks = [b for b in resp.get("output", {}).get("message", {}).get("content", []) if "reasoningContent" not in b]
        usage = resp.get("usage", {})
        return ChatTurn(blocks=blocks, input_tokens=usage.get("inputTokens", 0),
                        output_tokens=usage.get("outputTokens", 0), stop_reason=resp.get("stopReason"))

    def _result(self, resp) -> ProviderResult:
        # gpt-oss returns "reasoningContent" blocks (its thinking) before the answer. Keep only text.
        blocks = resp.get("output", {}).get("message", {}).get("content", [])
        text = "".join(b["text"] for b in blocks if "text" in b)
        usage = resp.get("usage", {})
        return ProviderResult(text=text, input_tokens=usage.get("inputTokens", 0),
                              output_tokens=usage.get("outputTokens", 0), stop_reason=resp.get("stopReason"))


# ----------------------------------------------------------------------------- OpenAI-compatible
class OpenAICompatProvider:
    name = "openai_compat"

    def __init__(self, *, base_url: str, timeout_s: float, api_key: str | None = None,
                 transport: httpx.BaseTransport | None = None):
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self.http = httpx.Client(base_url=base_url, timeout=timeout_s, headers=headers, transport=transport)

    def complete(self, model, system, messages, *, max_tokens, temperature) -> ProviderResult:
        chat = ([{"role": "system", "content": system}] if system else []) + \
               [{"role": m.role, "content": m.content} for m in messages]
        try:
            r = self.http.post("/chat/completions", json={"model": model, "messages": chat,
                                                          "max_tokens": max_tokens, "temperature": temperature})
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise ProviderError(f"openai_compat network: {type(exc).__name__}", retryable=True) from None
        if r.status_code == 429 or r.status_code >= 500:
            raise ProviderError(f"openai_compat HTTP {r.status_code}", retryable=True)
        if r.status_code >= 400:
            raise ProviderError(f"openai_compat HTTP {r.status_code}: {r.text[:200]}", retryable=False)
        body = r.json()
        usage = body.get("usage") or {}
        choice = body["choices"][0]
        return ProviderResult(text=choice["message"].get("content") or "",
                              input_tokens=usage.get("prompt_tokens", 0),
                              output_tokens=usage.get("completion_tokens", 0),
                              stop_reason=choice.get("finish_reason"))
