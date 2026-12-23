"""USD per 1 million tokens: (input, output).

Prices change. Check the Amazon Bedrock pricing page for your region before
relying on these numbers; update them here. Local models (Ollama, vLLM) cost 0
per token (you pay for the machine instead).
"""
PRICES_PER_MILLION: dict[str, tuple[float, float]] = {
    # On-demand prices published for us-west-2. We run in ap-south-1 (Mumbai), where
    # prices can differ slightly: TODO confirm Mumbai rates on the Bedrock pricing page.
    "openai.gpt-oss-120b-1:0": (0.15, 0.60),
    "openai.gpt-oss-20b-1:0": (0.07, 0.30),
    # embeddings: input tokens only (Cohere Embed returns no token count; we estimate chars / 4)
    "cohere.embed-multilingual-v3": (0.10, 0.0),
    # TODO: add "openai.gpt-oss-safeguard-20b" once its Mumbai price is confirmed (recorded as $0 until then)
}


def cost_usd(provider: str, model: str, input_tokens: int, output_tokens: int) -> float:
    if provider == "openai_compat":
        return 0.0
    price_in, price_out = PRICES_PER_MILLION.get(model, (0.0, 0.0))
    return round((input_tokens * price_in + output_tokens * price_out) / 1_000_000, 6)


def is_priced(provider: str, model: str) -> bool:
    return provider == "openai_compat" or model in PRICES_PER_MILLION
