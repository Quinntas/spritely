import "@fontsource-variable/instrument-sans";
import "./styles.css";
import { render } from "@solidjs/web";
import { App } from "./app.tsx";
import { connect } from "./state.ts";

connect();
render(() => <App />, document.getElementById("app")!);
