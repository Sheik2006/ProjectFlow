import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("renders accessible sign-in controls and the ProjectFlow welcome content", () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain('<main class="app-shell auth-shell">');
    expect(markup).toContain('<h1 id="welcome-title">Make great work happen.</h1>');
    expect(markup).toContain(
      "Your projects, people, and production workflow — together in one place.",
    );
    expect(markup).toContain('type="email"');
    expect(markup).toContain('name="email"');
    expect(markup).toContain('type="password"');
    expect(markup).toContain('name="password"');
    expect(markup).toContain(">Sign in</button>");
  });
});
