import { describe, expect, it } from "vitest";
import { formatSize, jpegName, readText, shownAs, showsItself } from "@/lib/files";
import { mayOpen, websitePage } from "@/lib/sandbox";
import { excerpt, plain, preview, readableLinks } from "@/lib/text";
import type { Message } from "@/lib/types";

const file = (mime: string, size = 1000) => ({ id: "1", name: "x", mime, size });

describe("files", () => {
  it("shows pictures and text, and leaves the rest to the Mac", () => {
    expect(shownAs(file("image/png"))).toBe("image");
    // A drawing can hold scripts, so it is read as text.
    expect(shownAs(file("image/svg+xml"))).toBe("text");
    expect(shownAs(file("text/html"))).toBe("text");
    expect(shownAs(file("application/pdf"))).toBeNull();
    expect(shownAs(file("text/plain", 5_000_000))).toBeNull();
    expect(showsItself(file("image/png", 10_000_000))).toBe(false);
  });

  it("reads and names them", () => {
    expect(readText(btoa(String.fromCharCode(...new TextEncoder().encode("გამარჯობა ✓"))))).toBe(
      "გამარჯობა ✓",
    );
    expect([jpegName("IMG_1.HEIC"), jpegName(null), jpegName(".png")]).toEqual([
      "IMG_1.jpg",
      "Photo.jpg",
      "Photo.jpg",
    ]);
    expect([formatSize(12), formatSize(1500), formatSize(2_340_000)]).toEqual(["12 bytes", "2 KB", "2.3 MB"]);
  });
});

describe("websites", () => {
  it("stay in their frame, behind the rules", () => {
    const page = websitePage(`"></iframe><script>out()</script>&quot;`);
    expect(page.match(/<\/iframe>/g)).toHaveLength(2);
    const inside = page.slice(page.indexOf('srcdoc="') + 8);
    // The first bare quote ends the attribute, after everything the agent wrote.
    expect(inside.slice(0, inside.indexOf('"'))).toContain("out()");
    expect(inside.slice(0, inside.indexOf('"'))).toContain("&amp;quot;");
    expect(inside.startsWith("<!doctype html><meta http-equiv=&quot;Content-Security-Policy&quot;")).toBe(
      true,
    );
    expect(page).not.toContain("allow-same-origin");
    expect(page).not.toContain("allow-top-navigation");
  });

  it("open nothing else", () => {
    expect(
      mayOpen("about:srcdoc", null) && mayOpen("file:///app/diagram.html", "file:///app/diagram.html"),
    ).toBe(true);
    for (const url of [
      "https://example.com/?q=secret",
      "mailto:a@b.c",
      "tel:1",
      "file:///etc/passwd",
      "goni://pair",
    ])
      expect(mayOpen(url, null), url).toBe(false);
  });
});

describe("text", () => {
  it("marks what a search found", () => {
    expect(excerpt("one \u{e000}two\u{e001}\nthree")).toEqual([
      { id: "0", text: "one ", found: false },
      { id: "1", text: "two", found: true },
      { id: "2", text: " three", found: false },
    ]);
  });

  it("shows links to notes as words", () => {
    expect(readableLinks("Read [[Plans.md]] and [[Plans#Q1|the plan]]")).toBe("Read Plans and the plan");
  });
});

describe("previews", () => {
  it("leaves out the formatting, not the words", () => {
    expect(plain("## Plan\n\n- [x] **Buy** _milk_\n- see [the list](https://x.y/z)")).toBe(
      "Plan Buy milk see the list",
    );
    expect(plain("Run `npm_run_all` in 2 * 3 places\n```sh\nls\n```")).toBe(
      "Run npm_run_all in 2 * 3 places ls",
    );
    expect(plain("| Room | Unread |\n|---|---:|\n| Ideas | 2 |")).toBe("Room | Unread Ideas | 2");
    expect(plain("1. One\n2. [[Plans#Q1|the plan]]")).toBe("One the plan");
  });

  it("says something for a message without words", () => {
    const message = (more: Partial<Message>) =>
      ({
        body: "",
        attachments: [],
        artifacts: [],
        status: "complete",
        author: { kind: "me" },
        ...more,
      }) as unknown as Message;
    expect(preview(message({ body: "Hi" }))).toBe("You: Hi");
    expect(preview(message({ attachments: [{ id: "1", name: "a.jpg", mime: "image/jpeg", size: 1 }] }))).toBe(
      "You: a.jpg",
    );
    expect(preview(message({ status: "streaming" }))).toBe("Writing…");
  });
});
