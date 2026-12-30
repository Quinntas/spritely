import "@fontsource-variable/instrument-sans";
import "./tokens.css";
import "./styles.css";
import { render } from "@solidjs/web";
import { App } from "./app.tsx";
import { desktop } from "./desktop.ts";
import { saveAll } from "./session.ts";
import { connect } from "./state.ts";

connect();
desktop?.onLeaving(saveAll);
render(() => <App />, document.getElementById("app")!);
