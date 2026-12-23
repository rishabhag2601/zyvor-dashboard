# Setting up on the Mac (and every problem we hit)

Machine: Apple Silicon (arm64), macOS 26.6, no Homebrew. Project folder: `~/zyvor-dashboard/shipmantra-ai`.

## 1. Python with uv

There was no `brew` and no `python`. We used **uv** (a fast Python and package manager) instead:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh     # installs uv into ~/.local/bin
uv python install 3.12
cd ~/zyvor-dashboard/shipmantra-ai
uv venv --python 3.12                               # creates .venv
source .venv/bin/activate
uv pip install -e ".[dev]"                          # run again whenever pyproject.toml changes
```

**Problem:** pasting commands with `# comments` gave `zsh: file or directory not found: #`.
**Why:** zsh treats `#` as an argument in interactive shells by default.
**Fix:** paste commands without comments, or run `setopt interactive_comments` (add it to `~/.zshrc` to keep it).

## 2. Freeing the machine: Ollama removed

Local models (qwen2.5:7b, llama3.1:8b, qwen2.5:3b) were deleted to free disk and memory; we use Bedrock instead.
```bash
ollama rm qwen2.5:7b llama3.1:8b qwen2.5:3b
pkill -9 -f "/Applications/Ollama.app"      # the menu-bar app kept restarting `ollama serve`
```
RegWatch needs `ollama pull <model>` again if it is run locally.

## 3. Docker Desktop

- Install Docker Desktop for **Apple Silicon**. Cancelling the Rosetta prompt is fine.
- **Problem:** `docker: command not found` although the app was installed.
  **Fix:** add the CLI folder to PATH in `~/.zshrc` (and `~/.zprofile`):
  `export PATH="$PATH:/Applications/Docker.app/Contents/Resources/bin"`
- **Problem:** "failed to connect to the docker API ... docker.sock" and the app would not open.
  **Fix:** quit Docker, delete its settings (`~/Library/Group Containers/group.com.docker`, `~/.docker`), reopen. An "Operation not permitted" message on one protected file is harmless.
- **Problem (came back twice):** `docker` vanished again in a terminal that had worked.
  **Why:** `source .venv/bin/activate` saves PATH when first run. Running it again while active restores that saved PATH, which was taken *before* Docker was added.
  **Fix now:** `deactivate && source ~/.zshrc && source .venv/bin/activate`, or open a new tab.
  **Fix forever:** Docker Desktop → Settings → Advanced → **System**, which installs `docker` into `/usr/local/bin`.

Start the stack and check it:
```bash
docker compose up -d                       # postgres, qdrant, redis
uvicorn app.main:app --reload              # terminal 1
curl localhost:8000/v1/health/ready        # terminal 2 → all "up"
```
`curl: connection refused` just means uvicorn isn't running: it needs its own terminal.

## 4. Database

```bash
alembic upgrade head                       # apply all migrations
python -m scripts.seed_brands              # zyvor, towish, shukham
python -m scripts.generate_sample_data     # 10,000 sample orders per brand + test users
docker compose exec postgres psql -U shipmantra -d shipmantra_ai -c "\dt"
```
The real dashboard database is **not** on the Mac (`ls ../prisma/*.db` finds nothing); it lives on the DigitalOcean server. Importing it is optional, and the snapshot contains real customer data: keep it outside the repo, never commit it.

## 5. AWS and Bedrock

```bash
uv tool install awscli && uv tool update-shell && source ~/.zshrc     # no Homebrew needed
aws configure --profile shipmantra         # key + secret, stored in ~/.aws/credentials
aws sts get-caller-identity --profile shipmantra
aws bedrock list-foundation-models --region ap-south-1 --by-provider openai --profile shipmantra --query "modelSummaries[].modelId"
python -m scripts.llm_smoke                # one real call, < $0.001
```

- **Incident:** an access key was pasted into a chat. It was treated as leaked: deactivated and deleted in IAM, and a new one created and stored only with `aws configure`. Rule: keys live in `~/.aws/credentials` (Mac) or an IAM role (server), never in chat, code, `.env` or git. `tests/test_no_secrets.py` fails the build if a key pattern appears in the repo.
- The newer Bedrock console has **no "Model access" page**: serverless models are enabled on first use. Some providers ask you to accept terms once on the model's page.
- The profile's default region (`ap-south-1` here) does not matter to the app; `AWS_REGION` in `.env` decides. We chose Mumbai.

## 6. Daily routine

```bash
cd ~/zyvor-dashboard/shipmantra-ai
source .venv/bin/activate
docker compose up -d
pytest
uvicorn app.main:app --reload
```
After unzipping a new step: `uv pip install -e ".[dev]"`, `pytest`, `alembic upgrade head`.
