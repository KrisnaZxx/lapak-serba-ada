import f320 from "./assets/hero-flash-320.webp";
import f480 from "./assets/hero-flash-480.webp";
import f640 from "./assets/hero-flash-640.webp";
import f960 from "./assets/hero-flash-960.webp";
import f1200 from "./assets/hero-flash-1200.webp";
import f1600 from "./assets/hero-flash-1600.webp";
import f2000 from "./assets/hero-flash-2000.webp";
import d320 from "./assets/hero-digital-320.webp";
import d480 from "./assets/hero-digital-480.webp";
import d640 from "./assets/hero-digital-640.webp";
import d960 from "./assets/hero-digital-960.webp";
import d1200 from "./assets/hero-digital-1200.webp";
import d1600 from "./assets/hero-digital-1600.webp";
import d2000 from "./assets/hero-digital-2000.webp";

export const heroSlides = {
  flash: {
    src: f1600,
    srcset: `${f320} 320w, ${f480} 480w, ${f640} 640w, ${f960} 960w, ${f1200} 1200w, ${f1600} 1600w, ${f2000} 2000w`,
  },
  digital: {
    src: d1600,
    srcset: `${d320} 320w, ${d480} 480w, ${d640} 640w, ${d960} 960w, ${d1200} 1200w, ${d1600} 1600w, ${d2000} 2000w`,
  },
};
