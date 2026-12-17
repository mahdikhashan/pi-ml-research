# Files, PDFs and tables

Open **Files** from the page panel (the button at the top right). One viewer holds everything you read and write.

## The file tree

The list on the left shows:

- the **code** the agent wrote on a branch, in folders, with a branch picker and a filter box;
- **Papers**: the papers read from a PDF;
- **Tables** you saved from the chat.

Choose a row to open it as a tab on the right. The button at the right end of the tab bar hides the list. Tabs show PDFs first, then code files, then tables, and each closes with its cross.

## Code

Code appears with syntax colours. When the chat points at a file it opens the tab and marks the lines it is talking about; the view follows each new version as the agent edits the file. Code is written only on a branch, so a method you ask for with `/implement` or `/reproduce` stays apart from your main history until you merge it.

## PDFs

A PDF opens as a tab, and several can stay open; each keeps its place.

- **Highlights.** The chat can highlight a passage and open the PDF there. A highlight is placed only where the quoted words are found in order in the PDF. The PDF itself is never changed.
- **Select text** to ask about it. The chat box shows what the next message is about.
- **Ask about this.** Pick a figure, table or formula and attach it to the message.
- **Zoom** with a trackpad pinch, or ⌘ with the scroll wheel (50 % to 400 %).
- **Interactive PDF.** The magic button reads the paper page by page with a layout model that runs on your machine. Figures, tables and formulas become things you can pick, citations open the cited paper's menu, and authors open their other papers.

## Tables from the chat

A table in a reply shows a small bar when you hover over it:

- **Open in Files** shows the table as a tab. Search the rows, click a column header to sort (numbers sort as numbers), copy it as CSV or download it.
- **Save** keeps the table with the research. Saved tables are listed under **Tables** in the file tree and can be deleted from their tab.
- **Download** saves the table as a CSV file.

A table you open but do not save is gone after a reload. Cells are plain text: links and bold in the reply's table are not kept in the viewer.
