// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { frameHasUserGesture, isOpenableLink, pageHasUserActivation } from "./open-link";

/** KOBE-656: the browser's checks before an app's link opens. */
const setActivation = (value: { isActive: boolean } | undefined) =>
  Object.defineProperty(navigator, "userActivation", { value, configurable: true });

afterEach(() => {
  Reflect.deleteProperty(navigator, "userActivation");
  document.body.innerHTML = "";
});

describe("frameHasUserGesture (review 3)", () => {
  const frame = () => {
    const iframe = document.createElement("iframe");
    document.body.append(iframe);
    return iframe;
  };

  it("is true only with page activation while that frame has focus", () => {
    const iframe = frame();
    const other = frame();
    setActivation({ isActive: true });
    iframe.focus();
    expect(frameHasUserGesture(iframe)).toBe(true);
    expect(frameHasUserGesture(other)).toBe(false);
    other.focus();
    expect(frameHasUserGesture(iframe)).toBe(false);
  });

  it("is false without activation, without the API, and without a frame", () => {
    const iframe = frame();
    iframe.focus();
    setActivation({ isActive: false });
    expect(frameHasUserGesture(iframe)).toBe(false);
    setActivation(undefined);
    expect(frameHasUserGesture(iframe)).toBe(false);
    expect(pageHasUserActivation()).toBe(false);
    setActivation({ isActive: true });
    expect(frameHasUserGesture(null)).toBe(false);
  });
});

describe("isOpenableLink", () => {
  it("takes absolute https without userinfo only", () => {
    expect(isOpenableLink("https://a.example/x")).toBe(true);
    for (const url of ["http://a.example", "javascript:x", "/x", "https://u@a.example", ""]) {
      expect(isOpenableLink(url)).toBe(false);
    }
  });
});
