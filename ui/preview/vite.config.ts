import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vite";
import base from "../vite.config";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default mergeConfig(
  base,
  defineConfig({
    plugins: [
      {
        name: "loom-preview",
        transformIndexHtml: {
          order: "pre",
          handler: (html) => ({
            html: html
              .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "")
              .replace("<title></title>", "<title>Loom preview (sample data)</title>"),
            tags: [
              {
                tag: "script",
                attrs: { type: "module", src: `/@fs/${path("./bridge.ts").replaceAll("\\", "/")}` },
                injectTo: "head-prepend",
              },
            ],
          }),
        },
      },
    ],
    server: {
      host: "127.0.0.1",
      port: 5188,
      strictPort: true,
      fs: { allow: [path(".."), path("../../src"), path("../../node_modules")] },
    },
  }),
);
