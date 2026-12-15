import { defineConfig } from "vite";

function preloadHeroPlugin() {
  return {
    name: "preload-hero-lcp",
    transformIndexHtml(html) {
      const heroMatch = html.match(/<img\b[^>]*class="hero-img"[^>]*>/);
      if (!heroMatch) return html;
      const tag = heroMatch[0];
      const src = tag.match(/\bsrc="([^"]+)"/)?.[1];
      const srcset = tag.match(/\bsrcset="([^"]+)"/)?.[1];
      const sizes = tag.match(/\bsizes="([^"]+)"/)?.[1];
      if (!src || !srcset) return html;
      const preloadTag = `    <link rel="preload" as="image" imagesrcset="${srcset}" imagesizes="${sizes || "(max-width: 760px) 100vw, 1200px"}" fetchpriority="high" />\n`;
      return html.replace(/(\s*<link rel="icon")/, `\n${preloadTag}$1`);
    },
  };
}

export default defineConfig({
  plugins: [preloadHeroPlugin()],
  server: { proxy: { "/api": "http://127.0.0.1:3000" } },
  build: { target: "es2022" },
});
