// Mock the host adapter, not the image library. No real socket, credentials or upstream code.
export default class RFB extends EventTarget {
  constructor(target, address) {
    super();
    const expected = new URL(import.meta.url).pathname.split("/guest/")[0] + "/websockify";
    const valid = arguments.length === 2 && target === document.getElementById("desktop")
      && address === "ws://" + location.host + expected;
    if (!valid || window.probe || window.testFailure === "constructor") throw Error("mock-private");
    const keyboard = document.createElement("textarea");
    keyboard.hidden = true;
    keyboard.tabIndex = -1;
    target.append(keyboard);
    window.probe = { client: this, exits: 0, keys: 0, tabs: 0, shifts: 0, clicks: 0, clipboard: 0 };
    const canvas = document.createElement("canvas");
    canvas.tabIndex = -1;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    target.append(canvas);
    canvas.addEventListener("mousedown", event => {
      if (event.button === 0 && !this.viewOnly) {
        window.probe.clicks++;
        if (this.focusOnClick) canvas.focus();
      }
    });
    for (const element of [canvas, keyboard]) {
      element.addEventListener("keydown", event => {
        if (this.viewOnly) return;
        window.probe.keys++;
        if (event.key === "Shift") window.probe.shifts++;
        if (event.key === "Tab") window.probe.tabs++;
        event.preventDefault();
      });
      for (const type of ["copy", "cut", "paste", "dragstart", "dragover", "drop"]) {
        element.addEventListener(type, () => window.probe.clipboard++);
      }
    }
  }

  disconnect() {
    window.probe.exits++;
    this.dispatchEvent(new Event("disconnect"));
    if (window.testFailure === "teardown") throw Error("mock-private");
  }
}
