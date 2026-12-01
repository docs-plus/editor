/**
 * P2.9b+ print loads every image first (image store spec §5.4): lazy
 * images turn eager, image views still resolving are waited for, every
 * image is decoded, and only then does the print dialog open; a wait has
 * a ceiling. ⌘P / Ctrl+P on a document page runs that print; elsewhere
 * the browser's own.
 */
import { afterEach, describe, expect, it } from "bun:test";

import {
  eagerImages,
  loadImagesForPrint,
  printWhenClosed,
  printWithImages,
} from "@/lib/print-images";
import { watchPrintImages } from "@/lib/print-key";

const originalPrint = window.print;

afterEach(() => {
  document.body.replaceChildren();
  window.print = originalPrint;
});

/** An editor with images whose `decode()` resolves when told to. */
function editorWith(count: number) {
  const editor = document.createElement("div");
  editor.className = "tiptap";
  const decoded: Array<() => void> = [];
  const images = Array.from({ length: count }, (_, i) => {
    const img = document.createElement("img");
    img.src = `https://example.com/${i}.png`;
    img.loading = "lazy";
    img.decode = () =>
      new Promise<void>((resolve) => {
        decoded.push(resolve);
      });
    editor.append(img);
    return img;
  });
  document.body.append(editor);
  return {
    editor,
    images,
    decodeAll: () => {
      for (const resolve of decoded.splice(0)) resolve();
    },
    /** `decode()` calls waiting to be resolved. */
    pending: () => decoded.length,
  };
}

/** Polls `check` every 5 ms, up to 2 s. */
async function until(check: () => boolean): Promise<void> {
  for (let waited = 0; !check() && waited < 2000; waited += 5)
    await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
}

describe("print loads every image first", () => {
  it("makes lazy images eager", () => {
    const { images } = editorWith(2);
    expect(eagerImages()).toBe(2);
    expect(images.map((img) => img.loading)).toEqual(["eager", "eager"]);
  });

  it("waits for pending views and decodes, then prints", async () => {
    const { editor, decodeAll } = editorWith(2);
    const shell = document.createElement("div");
    shell.dataset.hmLoading = "pending";
    editor.append(shell);
    let printed = false;
    window.print = () => {
      printed = true;
    };
    const done = printWithImages();
    await new Promise((r) => setTimeout(r, 120));
    expect(printed).toBe(false);
    // The view resolved: its image arrives, lazy.
    shell.dataset.hmLoading = "ready";
    const late = document.createElement("img");
    late.src = "https://example.com/late.png";
    late.loading = "lazy";
    let lateDecoded = false;
    late.decode = async () => {
      lateDecoded = true;
    };
    shell.append(late);
    await new Promise((r) => setTimeout(r, 120));
    expect(late.getAttribute("loading")).toBe("eager");
    expect(printed).toBe(false);
    decodeAll();
    await done;
    expect(lateDecoded).toBe(true);
    expect(printed).toBe(true);
  });

  it("gives up at the deadline; a broken image never blocks", async () => {
    const { images } = editorWith(1);
    const broken = document.createElement("img");
    broken.src = "https://example.com/broken.png";
    broken.decode = () => Promise.reject(new Error("EncodingError"));
    images[0].parentElement?.append(broken);
    // The first image's decode never resolves: returning at all is the deadline.
    const settled = await loadImagesForPrint(
      document.querySelector(".tiptap") as Element,
      performance.now() + 150,
    );
    expect(settled).toBe(false);
  });
});

describe("printWhenClosed (Print…, File › Print…)", () => {
  it("prints with images once no surface is open", async () => {
    const { decodeAll, pending } = editorWith(1);
    let printed = 0;
    window.print = () => {
      printed += 1;
    };
    const done = printWhenClosed();
    await until(() => pending() > 0);
    decodeAll();
    await done;
    expect(printed).toBe(1);
  });
});

describe("one print at a time", () => {
  it("a second print while one loads images joins it: one dialog", async () => {
    const { decodeAll } = editorWith(1);
    let printed = 0;
    window.print = () => {
      printed += 1;
    };
    const first = printWithImages();
    const second = printWithImages();
    expect(second).toBe(first);
    decodeAll();
    await Promise.all([first, second]);
    expect(printed).toBe(1);
    // Once it is done, the next print is a new one.
    const third = printWithImages();
    expect(third).not.toBe(first);
    decodeAll();
    await third;
    expect(printed).toBe(2);
  });

  it("a double ⌘P, or a held one, opens one dialog", async () => {
    const { decodeAll, pending } = editorWith(1);
    let printed = 0;
    window.print = () => {
      printed += 1;
    };
    const stop = watchPrintImages({ key: true });
    try {
      const key = (repeat: boolean) => {
        const event = new KeyboardEvent("keydown", {
          key: "p",
          metaKey: true,
          ctrlKey: true,
          repeat,
          cancelable: true,
        });
        window.dispatchEvent(event);
        return event;
      };
      key(false);
      key(false);
      expect(key(true).defaultPrevented).toBe(true);
      // The chunk loads and the wait starts: one image decode is pending.
      await until(() => pending() > 0);
      await new Promise((r) => setTimeout(r, 20));
      expect(pending()).toBe(1);
      decodeAll();
      await until(() => printed > 0);
      await new Promise((r) => setTimeout(r, 20));
      expect(printed).toBe(1);
    } finally {
      stop();
    }
  });
});

describe("⌘P / Ctrl+P and beforeprint", () => {
  const press = () => {
    const event = new KeyboardEvent("keydown", {
      key: "p",
      metaKey: true,
      ctrlKey: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event;
  };

  it("runs the app's print on a document page only", () => {
    const stop = watchPrintImages({ key: true });
    try {
      expect(press().defaultPrevented).toBe(false);
      editorWith(0);
      window.print = () => undefined;
      expect(press().defaultPrevented).toBe(true);
    } finally {
      stop();
    }
  });

  it("leaves the key alone where the host binds it (desktop)", () => {
    editorWith(0);
    const stop = watchPrintImages({ key: false });
    try {
      expect(press().defaultPrevented).toBe(false);
    } finally {
      stop();
    }
  });

  it("starts lazy loads on any beforeprint", () => {
    const { images } = editorWith(1);
    const stop = watchPrintImages({ key: false });
    try {
      window.dispatchEvent(new Event("beforeprint"));
      expect(images[0].loading).toBe("eager");
    } finally {
      stop();
    }
  });
});
