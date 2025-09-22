# Marp on Lambda

Custom AWS Lambda runtime powered by Bun that converts Markdown into editable PowerPoint files using Marp CLI and LibreOffice.

## Prerequisites

- Bun 1.2.8 or newer for local development
- Docker with buildx support
- AWS SAM CLI for local testing (`sam build`, `sam local start-api`)

## Install Dependencies

```bash
bun install
```

## Local Smoke Test

Run the handler directly and inspect the mocked response payload:

```bash
bun run app.js
```

## Build the Lambda Container

```bash
docker build -t marp-on-lambda .
```

## SAM Local Invocation

```bash
sam build --use-container
sam local start-api
```

Then send Markdown to the local endpoint and retrieve the generated PPTX (saved as `out.pptx`):

```bash
curl -sS \
  -X POST \
  -H 'Content-Type: text/markdown' \
  --data-binary @slides.md \
  http://127.0.0.1:3000/convert \
  | base64 --decode > out.pptx
```

## Deployment Overview

1. Build and push the container image to your ECR repository.
2. Deploy the SAM or CDK stack with `Runtime: provided.al2` and `PackageType: Image`.
3. Publish the `/convert` API Gateway endpoint and verify editable PPTX output in your production account.
