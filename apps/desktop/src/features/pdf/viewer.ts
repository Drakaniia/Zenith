// Entry of the PDF viewer page (pdf.html, served at zenith://pdf/ inside a tab's own webview).
// It is an ordinary untrusted page: no IPC bridge, only its document and save endpoints.
import { mount } from "svelte";
import PdfApp from "./PdfApp.svelte";
import ZenithTooltip from "../../shared/ui/ZenithTooltip.svelte";
import { pdfTooltipTarget } from "./pdf-tooltips";

const root = document.getElementById("app")!;
mount(PdfApp, { target: root });
mount(ZenithTooltip, { target: root, props: { root, id: "zenith-pdf-tooltip", findTarget: pdfTooltipTarget } });
