# Your data and privacy

## What is stored

Everything is a file in the data folder (see [Command line](../cli/)): your researches, their history, papers and PDFs, highlights, saved tables, settings and any literature index. Nothing is kept on a server of ours.

## What stays on your machine

- The backend listens on **127.0.0.1 only**.
- Search over the literature corpus, the PDF layout model and the file viewer run locally.
- **API keys** are encrypted with the system keychain and never written to the settings file.

## What is sent out

- **To your model provider.** Reading papers, answering questions and the chat send the text they work on to the provider you chose: Claude Code, or the provider of your API key. Check that provider's terms.
- **Web and paper sources.** Adding an arXiv id or a link downloads the paper. Only public addresses are fetched.
- **Diagnostics.** The app can report crashes and usage events to Sentry, without research content. You can turn this off under **Settings → General → Diagnostics**. A separate troubleshooting mode adds logs and can include research content; it is off by default.

## Removing your data

Quit the app and delete the data folder. Removing a paper or a file inside the app is a step in a research's history and can be undone; deleting the folder cannot.

## Open source

The code is under the Apache 2.0 licence: [github.com/mahdikhashan/pi-ml-research](https://github.com/mahdikhashan/pi-ml-research).
