/**
 * BOUNDARY (documents): the code a list's Export PDF is made with, so that it can be on the device without having been run.
 * Inputs: none. Output: `runExportPdfCode`, which runs the PDF library and the shared document and gives both.
 * Must not change: fetched only with import() (loadExportPdfCode in lib/export-records), which brings all of it and runs none of it: "eager" keeps
 * both in this file's own download and runs them at the call. So once this file is here an export needs no connection, and only an export has the
 * library run, which holds a phone up for a moment.
 */
export function runExportPdfCode() {
  return Promise.all([
    import(/* webpackMode: "eager" */ "@react-pdf/renderer"),
    import(/* webpackMode: "eager" */ "@/components/pdf/BaseDocumentPDF"),
  ]);
}
