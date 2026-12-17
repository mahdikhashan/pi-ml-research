# Models and providers

Open **Settings** with ⌘, or the button at the bottom of the left panel.

## Providers

The chat and each step of the analysis can use a different model.

- **Claude Code** is the default. It uses your own Claude Code sign-in, so there is no separate key. Pick `sonnet`, `opus` or `haiku`.
- **API keys** for other providers are added under **Settings → Providers**. Keys are encrypted with the system keychain and never written to the settings file.
- Some providers offer a **sign-in** instead of a key; the card walks you through it.
- **OpenCode** can run its models, including free ones, through the local OpenCode CLI, without a login or key.

**Settings → Agent** picks a provider and model for the chat and for each analysis role (reading papers, answering questions, verifying answers, and so on). Free models are marked.

## Auto

Choose **Auto** as the model and the app picks one for every message and analysis call. It takes the models that are strong enough for the task and have room for the request and its images, and orders them cheapest first: free models, then ones covered by a plan, then paid ones by price. If a model fails, the next one is tried, and the failed one rests for ten minutes. The chat shows the model and the reason under each reply.

## Tools and MCP servers

- **Settings → Tools** has a switch for every tool the chat can use.
- **Settings → MCP servers** lists servers whose tools are added to the chat. Some are included, such as a NeurIPS 2026 server and today's arXiv papers, and some are there but switched off, such as OpenReview, potentialpaper and the OpenPapers venues. Add your own with a command and arguments.
- The left panel's **Others** group has the same switches.

## Packages

**Settings → Packages** turns optional packages on or off, for example context compression for long chats, web search and page fetching, and image support for text-only models. Packages that send data to an outside service, such as tracing, are off by default.

## Environment variables

**Settings → Environment** stores variables, encrypted, for the tools and servers the chat starts. Names that change what code runs, such as `PATH`, are refused.

## Appearance

Choose **Black**, **White** or **System**, and a colour theme.
