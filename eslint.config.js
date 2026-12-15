// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/", "node_modules/", "src/gen/", "coverage/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/**/*.ts"],
    rules: {
      // React Native has fetch, Headers, AbortController and timers, and
      // nothing else from the browser: keep the SDK inside that set.
      "no-restricted-globals": [
        "error",
        ...["window", "document", "navigator", "location", "localStorage", "sessionStorage", "XMLHttpRequest", "self"].map(
          (name) => ({ name, message: "geo-js must run in React Native: use only fetch, Headers and AbortController" }),
        ),
      ],
    },
  },
);
