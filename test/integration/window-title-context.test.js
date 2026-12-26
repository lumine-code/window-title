const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

describe("Window title presentation contexts", () => {
  beforeEach(async () => {
    lumine.packages.loadPackage(path.resolve(__dirname, "../.."));
    lumine.config.set("window-title.template", "File");
    await lumine.packages.activatePackage("window-title");
  });
  afterEach(async () => {
    await lumine.workspace.discardEditorWindows();
  });

  it("keeps each physical title tied to its own active document", async (t) => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    const extra = await workspace.openEditorWindow({ show: false });
    const second = workspace.buildTextEditor({ buffer: undefined });
    t.mock.method(editor, "getTitle", () => "Main document");
    t.mock.method(second, "getTitle", () => "Additional document");
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    const main = lumine.packages.getActivePackage("window-title").mainModule;
    main.updateTitle();
    assert.equal(workspace.getActiveTextEditor(), second);
    assert.equal(document.title, "Main document");
    assert.equal(extra.getDocument().title, "Additional document");
    workspace.paneForItem(editor).activate();
    assert.equal(document.title, "Main document");
    assert.equal(extra.getDocument().title, "Additional document");
  });
});
