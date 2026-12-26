const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
describe("window-title lazy custom templates", () => {
  let main;

  beforeEach(async () => {
    lumine.config.set("window-title.template", "File");
    if (lumine.packages.isPackageLoaded("window-title")) {
      await lumine.packages.unloadPackage("window-title");
    }
    main = (await lumine.packages.activatePackage("window-title")).mainModule;
  });

  afterEach(async () => {
    await lumine.packages.unloadPackage("window-title");
    await lumine.workspace.discardEditorWindows();
  });

  async function holdImport(t) {
    const module = await main.importTemplateEngine();
    const { promise, resolve, reject } = Promise.withResolvers();
    t.mock.method(main, "importTemplateEngine", () => promise);
    return { release: () => resolve(module), fail: reject };
  }

  function custom(source) {
    lumine.config.set("window-title.custom", source);
    lumine.config.set("window-title.template", "Custom");
    return main.updateTemplate();
  }

  it("uses presets synchronously without importing the template engine", async (t) => {
    const editor = await lumine.workspace.open(__filename);
    t.mock.method(main, "importTemplateEngine");
    lumine.config.set("window-title.template", "Full Path");
    assert.equal(main.render(), editor.getPath());
    assert.equal(main.importTemplateEngine.mock.callCount(), 0);
  });

  it("shares a native import while keeping render synchronous after compilation", async (t) => {
    t.mock.method(main, "importTemplateEngine");
    const [first, second] = await Promise.all([
      main.ensureTemplateEngine(),
      main.ensureTemplateEngine(),
    ]);
    assert.equal(first, second);
    assert.equal(main.importTemplateEngine.mock.callCount(), 1);
    await custom("{{ appName }} custom");
    assert.equal(main.render(), "Lumine custom");
    assert.equal(document.title, "Lumine custom");
  });

  it("compiles only the latest template when configuration changes during import", async (t) => {
    const { release } = await holdImport(t);
    const first = custom("old");
    const second = custom("{{ appName }} latest");
    release();
    await Promise.all([first, second]);
    assert.equal(main.render(), "Lumine latest");
    assert.equal(document.title, "Lumine latest");
    assert.equal(main.importTemplateEngine.mock.callCount(), 1);
  });

  it("keeps a preset selected while a previous custom template is loading", async (t) => {
    const editor = await lumine.workspace.open(__filename);
    const { release } = await holdImport(t);
    const pending = custom("old custom");
    lumine.config.set("window-title.template", "Full Path");
    release();
    await pending;
    assert.equal(document.title, editor.getPath());
    assert.equal(main.parsedTemplate, null);
  });

  it("ignores errors and title publication after the owning generation is unloaded", async (t) => {
    const { fail } = await holdImport(t);
    const retired = main;
    const pending = custom("old custom");
    t.mock.method(lumine.notifications, "addWarning", () => {});
    await lumine.packages.unloadPackage("window-title");
    lumine.config.set("window-title.template", "File");
    main = (await lumine.packages.activatePackage("window-title")).mainModule;
    fail(new Error("Retired import failed"));
    await pending;
    assert.equal(retired.parsedTemplate, null);
    assert.equal(main.parsedTemplate, null);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
    assert.equal(document.title, "Lumine");
  });

  it("reports a current import failure and retries the next template update", async (t) => {
    t.mock.method(main, "importTemplateEngine").mock.mockImplementationOnce(async () => {
      throw new Error("Held import failed");
    });
    t.mock.method(lumine.notifications, "addWarning", () => {});
    await custom("{{ appName }}");
    assert.ok(
      lumine.notifications.addWarning.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          "window-title: invalid template",
          {
            detail: "Held import failed",
          },
        ]),
      ),
    );
    await main.updateTemplate();
    assert.equal(main.render(), "Lumine");
    assert.equal(main.importTemplateEngine.mock.callCount(), 2);
  });

  it("does not overwrite a reactivated package title after a successful retired import", async (t) => {
    const editor = await lumine.workspace.open(__filename);
    const { release } = await holdImport(t);
    const retired = main;
    const pending = custom("retired custom");
    await lumine.packages.deactivatePackage("window-title");
    lumine.config.set("window-title.template", "Full Path");
    main = (await lumine.packages.activatePackage("window-title")).mainModule;
    release();
    await pending;
    assert.equal(retired.parsedTemplate, null);
    assert.equal(main.render(), editor.getPath());
    assert.equal(document.title, editor.getPath());
  });

  it("resolves custom titles independently for every window after the shared import", async (t) => {
    const first = await lumine.workspace.open(__filename);
    const { release } = await holdImport(t);
    const pending = custom("{{ fileName }}");
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const second = lumine.workspace.buildTextEditor();
    t.mock.method(second, "getTitle", () => "Other window");
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    release();
    await pending;
    assert.equal(document.title, first.getTitle());
    assert.equal(extra.getDocument().title, "Other window");
    second.destroy();
  });

  it("renders the latest active item after loading instead of retaining its old filename", async (t) => {
    const first = await lumine.workspace.open(__filename);
    const { release } = await holdImport(t);
    const pending = custom("{{ fileName }}");
    const second = lumine.workspace.buildTextEditor();
    t.mock.method(second, "getTitle", () => "Current editor");
    const pane = lumine.workspace.paneForItem(first);
    pane.activateItem(second);
    release();
    await pending;
    assert.equal(document.title, "Current editor");
    second.destroy();
  });
});
