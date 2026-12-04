# Local Document Converter

Convert PDFs to Word, combine JPG and PNG images into a PDF, export PDF pages as PNG or JPG, or organize PDFs by merging, extracting, splitting, and rotating pages. Text to Document saves editable Word documents and searchable PDFs from plain text. PDF.js, pdf-lib, docx, and their runtime resources are installed with the project. Conversion takes place on your computer.

## 1. Install the tools

- Use 64-bit Windows 10. In **Settings → System → About**, look for **64-bit operating system** under **System type**.
- Install [Node.js 24 LTS](https://nodejs.org/en/download) using the Windows installer for your computer. Node.js runs the development tools. Its installer includes npm, which downloads the project's dependencies.
- Install [Visual Studio Code](https://code.visualstudio.com/download) to open the project and run commands.
- Microsoft Word is optional for conversion. Use Word to check how a converted document looks before submitting it.

The project pins Electron 45.6.1, PDF.js 6.5.438, pdf-lib 1.17.1, and docx 9.16.2. Electron 45 is a supported 64-bit release in the [Electron schedule](https://releases.electronjs.org/schedule). The app and its JavaScript dependencies were exercised together on Windows 10 build 19045 with Electron's renderer sandbox enabled. [Electron platform notes](https://www.electronjs.org/docs/latest/breaking-changes/#removed-windows-32-bit-ia32-and-linux-32-bit-arm-armv7l-support) · [PDF.js release](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438)

## 2. Open the project and set it up once

1. Open VS Code. Choose **File → Open Folder** and select **Tool Converter**, the folder containing `package.json`.
2. Choose **Terminal → New Terminal**. The terminal is the panel where you type commands. If its profile is PowerShell, choose **Command Prompt** from the dropdown beside the terminal's **+** button. In PowerShell, you can use `npm.cmd` in place of `npm`.
3. While connected to the internet, run these commands one at a time. Press Enter after each and wait for it to finish.

```text
node --version
npm ci
npm run setup
```

The first command shows which version of Node.js you installed. The second installs the locked dependency versions, and the third downloads the Electron development runtime. If you already ran setup successfully, you can skip these three commands on later launches.

## 3. Launch and convert

Close any older running copy of the app before launching after an update.

```text
npm start
```

### PDF → Word

1. Select **PDF → Word**, then click **Browse PDF** or drag one PDF from File Explorer into the drop area. Check the displayed filename and size.
2. Click **Choose location** and pick a folder and a Word filename in the Windows save dialog. Choose a local folder on an NTFS drive, such as a folder on your Windows drive. For private documents, use a folder outside OneDrive or other sync folders and avoid mapped network drives.
3. Click **Convert**. The status shows the current PDF page, when the Word document is being built, and when it is being saved. If the destination exists, choose **Keep Existing** or explicitly approve **Replace**.
4. After success, click **Open Output Folder**. Open the DOCX in Word and review it.
5. Click **Clear** to start over. Use the window's **X** to close the app and return to the terminal.

## Images → PDF

1. Select **Images → PDF** at the top. Use **Browse Images** or drag JPG, JPEG, and PNG files into the drop area. Use the thumbnails and filenames to check your selection.
2. Use **Move Up**, **Move Down**, and **Remove** to set the page order. The first image in the list becomes the first page.
3. Choose **A4**, **Letter**, or **Fit Page to Image**. A4 and Letter offer portrait and landscape. **Standard** adds a half-inch margin on each side. **No margins** uses the full available page.
4. Choose a location for the PDF, then click **Convert**. The app saves one PDF with one image on each page.

The app fits the entire image and keeps its proportions. It applies supported EXIF orientation, places transparent pixels over white, embeds JPEG image data without re-encoding, and embeds PNG pixel data losslessly. Fit Page to Image uses reliable physical-size metadata when present. Otherwise, it maps the image’s pixels at **150 DPI**. For example, a 1,500 × 900 pixel image makes a 10 × 6 inch page before margins at the default DPI.

## PDF → images

1. Select **PDF → Images**, then browse for or drop a PDF. Choose **All pages** or **Page range**. For example, `1-3,5` exports pages 1, 2, 3, and 5. Overlapping ranges export each page once in PDF order.
2. Choose **PNG** or **JPG** and **150 DPI** or **300 DPI**. Start with 150 DPI for smaller files. For JPG, the **JPG quality** slider controls compression.
3. Choose an output folder, then click **Export Images**. The app creates a new subfolder every time and uses the original PDF page numbers in filenames such as `document-page-001.png`.
4. Use **Open Output Folder** when finished. If a later page fails, the app tells you how many pages it already saved and lets you open their folder.

The app respects the PDF’s displayed page rotation. Both formats use a white background. PDFs still have a 25 MB input limit. An export is limited to 500 pages, and each rendered page must fit within 24 megapixels and 16,000 pixels per side. If a page exceeds those limits at 300 DPI, try 150 DPI.


## Organize PDFs

**Merge PDFs** — Use **Browse PDFs** or drag PDFs into the drop area. Check the filenames and page counts, then use **Move Up**, **Move Down**, or **Remove** to set the order. Select **Save Merged PDF** to choose a new file. Merge needs at least two PDFs and keeps the original page order inside each file.

**Split / Extract PDF** — Choose a PDF and a mode.

- **Extract selected pages** saves one new PDF. Enter a range such as `1-3,5,8-10`. Spaces are allowed, repeated pages are counted once, and the app uses the original document order. Check the normalized selection and page count before clicking **Save Extracted PDF**.
- **Split into individual pages** saves every page as a separate PDF. Choose a parent folder. The app creates a new subfolder and names files such as `document-page-001.pdf`. If a later page fails, the app reports how many it already saved and leaves those files available.

**Rotate PDF** — Choose all pages or a page range, then pick 90° clockwise, 90° counterclockwise, or 180°. **Preview rotation** shows up to three affected pages. Save the result to a new PDF. Each rotation is added to the page’s existing rotation.

PDF changes can invalidate digital signatures. Keep your original files. The organization tools reject encrypted PDFs and PDFs with detected certification restrictions. Use an unlocked, authorized copy when appropriate.

Each input PDF can be up to 25 MB and 500 pages. Merge accepts up to 20 PDFs, 100 MB, and 500 pages in total. A generated PDF is limited to 256 MiB. For replacement of an existing output, the app asks for confirmation. Choose a local NTFS folder for safe file publication.


## Text to Document

1. Open **Text to Document**. Type or paste into **Plain text**, use **Load TXT**, or drop one `.txt` file on the editor. The filename and character count appear below it. You can edit loaded text before exporting. **Clear** asks for confirmation whenever the editor contains text.
2. Choose **Word (.docx)** or **PDF (.pdf)**. Set A4 or Letter, portrait or landscape, Normal (1 inch) or Narrow (½ inch) margins, 10–18 pt font size, left/center/right alignment, and single or 1.5 line spacing.
3. Click **Export**, choose a location in the Windows save dialog, and then use **Open Output Folder**. Exports contain plain text and your chosen formatting. The editor keeps text only in memory and asks before switching tools or closing the app when unexported text would be discarded.

TXT loading supports UTF-8 with or without a BOM, plus UTF-16 little- and big-endian files with a BOM. If the app reports an encoding error, open the source in a text editor that reads it correctly and save a new UTF-8 copy. Limits are **400 KB for a TXT file**, **100,000 UTF-16 units and 4,000 lines** in the editor, and **500 generated PDF pages**. The counter displays Unicode code points. The app normalizes line endings and expands tabs to four-column stops. PDF export also composes canonically equivalent Unicode sequences, such as a letter followed by a combining accent, where possible.

Both formats use Noto Sans Regular. PDF embeds the font using the small fontkit adapter required by pdf-lib. Word references the family name and may substitute another font if Noto Sans is absent. For the closest appearance, install the included TTF in Windows before opening the DOCX. Noto Sans primarily covers Latin, Greek, Cyrillic, and common symbols. If an export lists unsupported code points, remove or replace those characters, then export again. [Noto Sans font and SIL Open Font License](assets/fonts/OFL-NotoSans.txt) · [pdf-lib custom-font support](https://github.com/Hopding/pdf-lib#embed-font-and-measure-text)


## Office → PDF

Select **Office → PDF** and load one **Word `.docx`**, **Excel `.xlsx`**, or **PowerPoint `.pptx`** file. Choose an engine and select **Convert**. The Windows save dialog lets you choose the PDF filename. After success, use **Open Output Folder**.

| Engine | What it needs |
| --- | --- |
| Automatic | Prefers the installed Microsoft application for the selected file. Otherwise, it uses installed LibreOffice. |
| Microsoft Office | A registered, activated Windows desktop installation of the relevant Word, Excel, or PowerPoint application. Each is detected separately. Open the relevant app yourself once to finish any setup, then close it before converting. |
| LibreOffice | An installed Windows version that supports headless PDF export and JSON filter options. If detection fails, use **Locate LibreOffice** to choose `soffice.exe` or `soffice.com` in its `program` folder. |

When the selected engine fails, the app reports the error. For eligible engine failures, **Retry with** offers the other installed engine as a separate choice. A blocked or restricted document needs a trusted, authorized copy. If neither engine is available, the other tools still work.

Word exports the document. PowerPoint exports slides. Excel exports visible worksheets using the workbook’s existing page setup and print areas. Check the PDF for cut-off columns or unexpected page breaks. Fonts and engine choice can affect page breaks, wrapping, and appearance. Legacy and macro-enabled formats are unsupported.

The app uses local document export APIs. Microsoft Office automation can display a window or a first-run prompt. It refuses to start when the relevant Microsoft application is already running or the session cannot be verified. PowerPoint uses a single instance, so the app closes only the presentation it opened and releases its automation reference. After a timeout, save any open work and close the relevant Office application before retrying. LibreOffice runs in a private, temporary profile and process group for each export.

The app blocks internet-zone files and rejects common active or externally linked Office content before opening a file. It disables macros and external-link updates where supported and respects Protected View and existing Office restrictions. These checks cannot guarantee that the installed suite or an add-in never accesses the network. Disconnect the network for documents that must stay offline. For a Protected View or password error, use an unlocked, trusted, authorized copy without changing Office security policies. [Microsoft automation session behavior](https://learn.microsoft.com/en-us/previous-versions/office/troubleshoot/office-developer/use-visual-c-automate-run-program-instance) · [LibreOffice PDF export parameters](https://help.libreoffice.org/latest/en-US/text/shared/guide/pdf_params.html)

Exports time out after two minutes. A job may briefly keep its temporary folder locked if its engine is still active. The app reports the folder path when cleanup fails. The input limit is 50 MB, the expanded Office package limit is 250 MB, and the output limit is 100 MB and 500 pages.


## 4. Test safely with the sample files

Run `npm test` for the automated file-safety and Electron conversion tests. The tests use synthetic PDFs, verify editable text, media and table markup inside the DOCX, and exercise errors and repeated conversions. The tests also check image ordering, output PDF sizes and pixels, transparency, orientation, DPI, ranges, safety limits, and partial page exports. The PDF organization tests verify order, page sizes, relative rotation, preserved content streams, extractable text, collisions, and partial splits. Text tests also cover encoding, editable DOCX, embedded PDF fonts, text extraction, wrapping, pagination, unsaved-text prompts, and safe file replacement. The UI automation uses simulated responses from the Windows dialogs and Explorer. The checks inspect the output file structure. Visual accuracy requires opening the DOCX in Word.

Use the files in `test/fixtures` for these manual checks.

- **Word layout.** Convert `text.pdf`, `image.pdf`, `table.pdf`, and `chart.pdf`. In Word, compare line breaks, alignment, pictures, table cells, and the captured chart with the PDFs. Try editing the text and one table cell. Convert `scan.pdf` and check that the scanned-style page appears as an image and the app shows a warning.
- **Disconnected operation.** Finish setup and close the app. Turn off Wi-Fi and unplug Ethernet if connected. Run `npm start`, convert `image.pdf` and `table.pdf`, and check the saved documents. Reconnect when finished.
- **Unicode and drag and drop.** Copy `text.pdf` to a filename such as `José 学校.pdf`. Drag it from File Explorer, save as `Résumé 学校.docx`, then click **Open Output Folder**.
- **Failures.** Try `corrupt.pdf`, `locked.pdf`, `blank.pdf`, and `unsupported.pdf`. Look for readable errors and check that the chosen destination has no new DOCX. The password test file has a synthetic encryption dictionary that triggers the locked-file path. Use an unlocked copy of any real password-protected PDF.
- **File collisions.** Convert a fixture twice to the same DOCX. Decline replacement and check the first file is intact. Repeat and approve replacement. Try again while Word holds the output file open. If saving fails, check that the previous output remains usable.
- **Repeated conversions.** Clear after a success and convert another fixture. Try again after an error. Use `mixed.pdf` to check page progress and the warning for a blank page.

To recreate the included sample PDFs, run `node test/fixtures.cjs` and `node test/organization-fixtures.cjs`.

### Manual checklist for the image tools

- **Order and appearance.** In **Images → PDF**, add `portrait-transparent.png`, `landscape-photo.jpg`, and `oriented-photo.jpeg` from `test/fixtures`. Drag at least one image from File Explorer. Use **Move Up** and **Move Down**, remove the middle image, and check that the saved PDF follows the visible order. Try A4 portrait, Letter landscape, and Fit Page to Image with and without margins. The transparent background should be white and the EXIF photo should display vertically, green on top and blue on the bottom.
- **Export and rotation.** In **PDF → Images**, use `rotated-pages.pdf`. Export all pages at 150 DPI as PNG, then export page `2` at 300 DPI as JPG. Check rotation, sequential progress, page numbers in the filenames, the JPG quality control, and the separate subfolders. Try an invalid range such as `3-1` and confirm the app reports the error.
- **Native dialogs and Unicode.** Rename a sample to `José 学校.pdf`, then export it through the native folder dialog. Open the resulting folder through the app. For Images → PDF, also try saving to an existing PDF and choose **Keep Existing**.
- **Disconnected operation.** After setting up the dependencies, close the app, turn off Wi-Fi, and unplug Ethernet if connected. Relaunch with `npm start`. Convert the sample images to PDF, export pages from the resulting PDF, and convert `text.pdf` to Word. Reconnect when finished.


### Manual Windows checklist for PDF organization

- **Page order and appearance.** In **Merge PDFs**, add `organize-alpha.pdf` and `organize-beta.pdf` from `test/fixtures`. Move Beta above Alpha and save. The order should be “Beta one”, “Alpha one”, “Alpha two”. Check that the pages keep their different sizes and orientations. Select and copy some text in your PDF viewer.
- **Extraction and splitting.** Open the merged PDF. Enter ` 3,1,3 ` and check that the summary shows `1, 3` and two pages. Extract and check the order. Switch to **Split into individual pages** and check that the new subfolder contains three numbered one-page PDFs. Run it again and check that both subfolders remain.
- **Rotation.** Open `organize-alpha.pdf`. Choose page `1` and rotate clockwise. Compare the thumbnail and saved PDF with the source. The first page should turn another 90° and the second should keep its original orientation.
- **Windows file handling.** Use File Explorer to drop a sample renamed `José 学校.pdf`. Try saving to the original path and to a different existing PDF. Verify that the original is protected, **Keep Existing** preserves the other file, and an approved replacement succeeds.
- **Errors and disconnected use.** Try `corrupt.pdf` and `locked.pdf`. Check that the app names the problem file and asks for an unlocked copy when needed. After setup, close the app, turn off Wi-Fi, and unplug Ethernet if connected. Relaunch and run merge, extract, split, and rotate. Check each output and then reconnect.
- **Regression.** In the same window, convert `text.pdf` to Word, combine the sample JPG and PNG into a PDF, and export one page from that PDF to an image.


### Manual Windows checklist for Text to Document

- **Word.** Load or drop `test/fixtures/text-document.txt`. Edit the text and export a DOCX. Open it in Word, select and edit a paragraph, and check blank lines, indentation, margins, and line spacing. For a long unbroken string, check that Word wraps it and moves onto additional pages. If Word substitutes the font, install `assets/fonts/NotoSans-Regular.ttf` and reopen the output.
- **PDF.** Paste a long paragraph, a long unbroken string, and enough lines to span multiple pages. Export PDF with Narrow margins and landscape orientation. Check that text stays inside the margins, page breaks occur normally, and you can search, select, and copy Café, Ω, and Ж.
- **Files and warnings.** Try a TXT filename such as `Note José 学校.txt` and save to a Unicode filename. Try an emoji and check for a clear unsupported-character error. Edit an unexported draft, then try Clear, another tool, and the window’s close button. Check that choosing **Keep Editing** retains the text.
- **Offline and regression.** After setup, close the app, turn off Wi-Fi, and unplug Ethernet if connected. Relaunch and export both formats. In the same window, try PDF → Word, Images → PDF, PDF → Images, merge, extract/split, and rotate with the existing samples. Reconnect when finished.


### If Office export reports a close or cleanup problem

Open **Office diagnostics** under the Office → PDF result. It shows the engine and application, whether opening, export, validation, and publication completed, and which operation failed. When available, it includes the exception type, HRESULT, and helper stack lines. It excludes document contents, raw engine output, and source and output paths.

If a validated PDF was saved and the conversion document could not close, use **Open Output Folder** for the PDF. If the conversion document is still open in Office, close only that document without saving changes.

To report the issue, save your work and close the relevant Office application, restart the converter, choose **Microsoft Office** explicitly, and retry. Send the status line and the text inside **Office diagnostics**. If possible, retry the included `office-document.docx` sample and say whether it gives the same result. The following command runs the same export and cleanup flow on the generated Word sample and prints the diagnostic summary.

```powershell
node test/office-integration.cjs microsoft docx
```


### Manual Windows checklist for Office export

- **Microsoft Office.** Close Word, Excel, and PowerPoint after saving your work. Use the explicit Microsoft Office engine with `office-document.docx`, `office-visible-worksheets.xlsx`, and `office-slides.pptx` from `test/fixtures`. Word and PowerPoint should each produce one page. Excel should produce two pages from its two visible worksheets and omit the hidden worksheet.
- **LibreOffice.** Use the same three files with the explicit LibreOffice engine. If detection fails, locate the installed executable. Repeat with a separate LibreOffice window open and check that its unrelated document remains open.
- **Both engines or neither.** With both installed, check that Automatic uses the relevant Microsoft application and that each explicit choice works. If conversion fails, try the offered explicit retry and compare layouts. On a machine with neither suite, check that Office conversion is disabled and the existing tools remain available.
- **Files and safety.** Rename copies using Unicode and spaces, such as `Résumé 学校.docx`. Confirm that declining replacement keeps the existing PDF and accepting replacement saves a readable PDF. Verify the source remains unchanged. Try a corrupt, encrypted, or Windows-blocked copy and look for an actionable error.
- **Existing Microsoft session and timeouts.** Leave an unrelated document open in the relevant Microsoft application. Try a conversion and confirm that the app refuses and the unrelated document stays open. For an engine hang, let the timeout expire and check that Convert becomes available again. Review any reported temporary folder after closing the engine.
- **Offline and regression.** Disconnect Wi-Fi and Ethernet, then export each format with the intended installed engine. Also exercise PDF → Word, both image tools, the PDF organization tools, and Text to Document. Reconnect when finished.

The automated suite uses mocked process responses for engine selection, argument passing, and timeout behavior. It also exercises the real Windows package preflight without opening Office. To run the separate integration check on an installed suite, use one of these commands after saving and closing relevant Microsoft Office windows.

```powershell
node test/office-integration.cjs microsoft
node test/office-integration.cjs libreoffice
```


## Known limitations

- The LibreOffice path requires an installed desktop suite with headless PDF export and JSON filter support. A workbook with visible chart sheets requires the Microsoft Excel engine. Documents using embedded objects, external data connections, unsupported active content, or trusted-origin restrictions may need an authorized clean copy.

- Text to Document uses one Noto Sans font. Many scripts and emoji fall outside its coverage. Word substitutes the font when necessary, and Word and PDF may wrap or paginate differently.

- Merge, extract, and split copy pages and their resources with pdf-lib. The output keeps text and vector page content. Document-level features such as forms, bookmarks, named destinations, attachments, layers, page labels, and accessibility structure may be lost or changed. Page-level links and annotations may survive copying with broken destinations or missing document context. [pdf-lib page-copy API](https://pdf-lib.js.org/docs/api/classes/pdfdocument#copypages)
- Rotation edits the existing page rotation metadata and saves a new copy. Preview thumbnails show up to three affected pages and omit annotations. Complex interactive features and digital signatures can be affected by rewriting the PDF. Feature warnings cover common PDF structures when detected.

- PDF and Word lay out pages differently. Fonts, line wrapping, text order, page rotation, columns, and spacing can change.
- The app reconstructs some bordered tables and copies some detected bar charts as pictures. Table cell merges, unbordered tables, forms, annotations, and complex graphics may be missed. Warnings identify some omissions.
- Scanned content may appear as an image. Text recognition is not included. Fully blank or unsupported documents produce an error.
- Images → PDF accepts up to 50 still JPG or PNG files, 20 MB and 30 megapixels per image, 16,000 pixels per side, and 75 MB and 100 megapixels per job. PDF output is limited to 256 MiB. Some specialized JPEG encodings and animated PNGs are unsupported. Color can shift for images with unusual color profiles.
- Individual exported pages are limited to 100 MiB. A very large job may require more disk space or a smaller page range.
- Files with many pages or large images can take longer and need extra memory. Generated Word files are limited to 256 MiB.
- New output files are published atomically using filesystem hard links. Save to a local NTFS folder if a removable drive or filesystem does not support them.

## Share an error without sharing your document

Send the step you were on, the exact on-screen error, and whether the same thing happens with an included sample. For setup errors, send the command you ran, the output of `node --version` and `npm --version`, and the relevant terminal error lines with personal filenames and paths removed. If you share a screenshot, use a sample PDF or hide private names and content.

## Project files

| Folder | What it contains |
| --- | --- |
| `assets/fonts/` | Noto Sans Regular and its redistribution license |
| `reference/` | The original supplied JavaScript files |
| `src/ui/` | The desktop screen and controls |
| `src/conversion/` | Conversion modules, workers, and the adapted PDF-to-Word layout reconstruction |
| `src/` | Electron window, narrow preload bridge, and file handling |
| `scripts/` | Local development launcher |
| `test/` | Automated checks, fixture generator, and sample PDFs and images |

