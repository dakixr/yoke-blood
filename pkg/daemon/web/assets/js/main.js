import { html, render } from "../vendor/htm-preact.js";
import { App } from "./app.js";
import { controller } from "./state/controller.js";
import { installPreferenceEffects } from "./state/preferences.js";
import { store } from "./state/store.js";

installPreferenceEffects(store);
render(html`<${App} />`, document.getElementById("app"));
void controller.start();
