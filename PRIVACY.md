# Privacy Policy

Web to Doc - 网页导出助手 runs locally in the browser.

The extension reads selected webpage content only when you use actions such as temporary storage, copy, or export. The selected text, tables, images, export settings, language preference, and site blacklist are stored in the browser's local storage.

This project does not include account login, analytics SDKs, tracking scripts, or remote upload logic. To include webpage images in exported Word documents, the extension may request image resources from the current webpage and convert them locally.

Version 2.2.2 for Chrome and Edge uses the `unlimitedStorage` permission to store larger collections locally. The extension uses `chrome.storage.local` for article records and settings, and IndexedDB for new image attachments. You can check usage, change the storage limit, or delete saved items. Lowering the limit does not delete existing articles.

Uninstalling the extension or clearing extension storage removes locally stored data.
