import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { type MarkdownOptions, renderMarkdown } from "@/lib/markdown";

function md(source: string, options?: MarkdownOptions) {
  return render(<div>{renderMarkdown(source, options)}</div>).container.firstElementChild as HTMLElement;
}

describe("renderMarkdown", () => {
  it("formats bold, italic, strike and code, also next to Georgian letters", () => {
    const el = md("**Objective (TTFD)**-ს, *დილით*, ~~old~~ and `npm i`");
    expect(el.querySelector("strong")?.textContent).toBe("Objective (TTFD)");
    expect(el.querySelector("em")?.textContent).toBe("დილით");
    expect(el.querySelector("del")?.textContent).toBe("old");
    expect(el.querySelector("code")?.textContent).toBe("npm i");
    expect(el.textContent).toBe("Objective (TTFD)-ს, დილით, old and npm i");
  });

  it("leaves snake_case, lone stars and escapes alone", () => {
    const el = md("my_var_name, 2 * 3 * 4 and \\*not italic\\*");
    expect(el.querySelector("em")).toBeNull();
    expect(el.textContent).toBe("my_var_name, 2 * 3 * 4 and *not italic*");
  });

  it("turns links and bare URLs into links that open through the callback", () => {
    const onLink = vi.fn();
    const el = md(
      "[მწარმოებლის ინსტრუქცია](https://www.example.com/products/thiamax/) · see https://example.org/a_(b).",
      { onLink },
    );
    const links = el.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]?.textContent).toBe("მწარმოებლის ინსტრუქცია");
    expect(links[0]?.getAttribute("href")).toBe("https://www.example.com/products/thiamax/");
    expect(links[1]?.textContent).toBe("https://example.org/a_(b)");
    fireEvent.click(links[0] as HTMLElement);
    expect(onLink).toHaveBeenCalledWith("https://www.example.com/products/thiamax/");
  });

  it("never makes javascript or file links, and never loads images", () => {
    const el = md("[x](javascript:alert(1)) [y](file:///etc/passwd) ![pic](https://example.com/p.png)");
    const links = el.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/p.png");
    expect(el.querySelector("img")).toBeNull();
  });

  it("keeps single line breaks and splits paragraphs on blank lines", () => {
    const el = md("one\ntwo\n\nthree");
    const paragraphs = el.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0]?.querySelectorAll("br")).toHaveLength(1);
  });

  it("renders headings, quotes, rules and code blocks", () => {
    const el = md("## Plan\n> quoted **text**\n\n---\n```ts\nconst a = 1;\n  **not bold**\n```");
    expect(el.querySelector("h4")?.textContent).toBe("Plan");
    expect(el.querySelector("blockquote strong")?.textContent).toBe("text");
    expect(el.querySelector("hr")).not.toBeNull();
    expect(el.querySelector("pre code")?.textContent).toBe("const a = 1;\n  **not bold**");
    expect(el.querySelector("pre code")?.getAttribute("data-language")).toBe("ts");
  });

  it("shows a code block that is still being written", () => {
    expect(md("```\nline one").querySelector("pre")?.textContent).toBe("line one");
  });

  it("renders nested, numbered and task lists", () => {
    const el = md("1. First\n2. Second\n   - inner **a**\n   - inner b\n3. Third\n\n- [x] done\n- [ ] todo");
    const ol = el.querySelector("ol");
    expect(ol?.children).toHaveLength(3);
    expect(ol?.querySelectorAll("ul li")).toHaveLength(2);
    expect(ol?.querySelector("ul strong")?.textContent).toBe("a");
    const boxes = el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect([...boxes].map((b) => b.checked)).toEqual([true, false]);
  });

  it("renders tables with alignment", () => {
    const el = md("| Name | Dose |\n|:--|--:|\n| B1 | `100 mg` |\n| Mg | 200 |");
    expect([...el.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["Name", "Dose"]);
    expect(el.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(el.querySelector("td code")?.textContent).toBe("100 mg");
    expect((el.querySelectorAll("td")[1] as HTMLElement).style.textAlign).toBe("right");
  });

  it("highlights mentions of known agents only", () => {
    const el = md("ask @claude, not @nobody or me@claude.ai", { mentions: new Set(["claude"]) });
    const spans = el.querySelectorAll("span");
    expect(spans).toHaveLength(1);
    expect(spans[0]?.textContent).toBe("@claude");
  });

  it("does not render HTML", () => {
    const el = md("<b>hi</b><script>alert(1)</script>");
    expect(el.querySelector("b, script")).toBeNull();
    expect(el.textContent).toBe("<b>hi</b><script>alert(1)</script>");
  });
});
