import { startLaunchPage } from "./crm_offline_launch_page";

// the bundle is loaded in the page's head: wait for the form
const start = () => startLaunchPage(document.querySelector(".o_crm_offline_launch"));
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
    start();
}
