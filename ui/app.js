import { createApp, h } from "vue";
import App from "./App.vue";
import "./app.css";

const code = location.hash.slice(1);
if (location.hash) history.replaceState(null, "", location.pathname);
const app = createApp(App, { code });
app.component("Icon", {
  props: { path: String, size: { type: Number, default: 18 } },
  setup(props) {
    return () => h("svg", {
      viewBox: "0 0 24 24", width: props.size, height: props.size, fill: "currentColor", "aria-hidden": "true",
    }, [h("path", { d: props.path })]);
  },
});
app.mount("#app");
