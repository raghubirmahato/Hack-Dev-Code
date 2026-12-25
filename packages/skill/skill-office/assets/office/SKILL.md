---
name: office
description: Create, read, edit, and validate Word, PowerPoint, and Excel files and PDF reports or letters; render, convert or recalculate. Load first to enable document_convert and document_recalculate.
---

# Office tasks

`document_render` is always available; `document_convert` and `document_recalculate` arrive on the next step. If one is missing later, load `office` again. Bundled Python includes `pypdf` for existing PDFs.

## A new presentation, workbook, letter, report or PDF

A PDF is made here too: write it with `Doc`, charts and tables included, turn it into a PDF with `document_convert`, and copy that to its place. Install no PDF, chart or statistics library. To analyse a table, one script with `pandas` and the kit's `sure` prints all the figures a report needs and how sure they are; then write the report. The charts are finished as they come: do not try them out first.

Use the kit below. Write one short script that holds only the content, usually 20 to 60 lines, run it, mend what `save()` prints, look at the result once with `document_render`, and deliver. Do not write helpers of your own for text boxes, shapes, tables, charts, totals or fonts, do not plan coordinates in your thinking, and do not look for other libraries: place things roughly, look, and move what sits badly. The objects of python-pptx, openpyxl and python-docx are there for anything the kit lacks.

The manual below is complete: do not read the kit's source, and do not check first which Office programs are installed. `save()` checks the file and prints what to compare, so one look at the picture is enough: write no scripts that check or inspect the result. Keep the script and the result in the user's folder. A workbook asked for as one sheet is one report sheet; the data sheet that its formulas read stays behind it.

## Existing files

- python-docx, python-pptx, and openpyxl cannot open legacy `.doc`, `.ppt`, or `.xls` files; convert them with `document_convert` first.
- To change or translate the text of a `.docx` or `.pptx`, use the kit's `pieces` and `rewrite`: they keep the look and pick the font for the script. One look at the result is enough.
- Word: change text inside runs; assigning `paragraph.text` drops the paragraph's run formatting. Chinese, Japanese, and Korean text needs a `w:eastAsia` font in addition to `run.font.name`.
- PowerPoint: python-pptx cannot measure whether text fits its box; render changed slides to check overflow and overlap.
- Excel: openpyxl writes formulas without calculated values; use `document_recalculate` when results must show. Writing a pandas DataFrame over an existing workbook drops its other sheets, formulas, and formatting.

Keep the original file unless the user asks to replace it.
