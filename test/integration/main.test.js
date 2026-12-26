const { describe, beforeEach, afterEach, mock, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const os = require("os");
const path = require("path");
const { CompositeDisposable, Disposable, Emitter } = require("lumine");

describe("Window Title package", () => {
  let setRepresentedFilename;
  let services;

  beforeEach((t) => {
    document.title = "Lumine";
    services = new CompositeDisposable();
    setRepresentedFilename = t.mock.method(
      lumine.applicationDelegate,
      "setRepresentedFilename",
      () => {},
    );
  });

  afterEach(() => services.dispose());

  function projectProvider(title) {
    const emitter = new Emitter();
    const provider = {
      getCurrentProject: () => ({ title }),
      onDidChangeCurrentProject: mock.fn((callback) => emitter.on("change", callback)),
      ensureIndex: mock.fn(async () => {}),
      change: () => emitter.emit("change"),
    };
    services.add(new Disposable(() => emitter.dispose()));
    return provider;
  }

  function publish(provider) {
    const edge = lumine.packages.serviceHub.provide("project-list", "1.0.0", provider);
    services.add(edge);
    return edge;
  }

  async function activate(customTemplate) {
    lumine.config.set("window-title.template", "Custom");
    lumine.config.set("window-title.custom", customTemplate);
    const pack = await lumine.packages.activatePackage("window-title");
    await pack.mainModule.updateTemplate();
    return pack;
  }

  it("updates the title and represented filename from workspace state", async () => {
    const projectPath = path.dirname(__filename);
    const filePath = __filename;
    const renamedPath = path.join(projectPath, "renamed.js");
    lumine.project.setPaths([projectPath]);

    await activate("{{ fileName }} — {{ projectName }}");
    const editor = await lumine.workspace.open();
    editor.getBuffer().setPath(filePath);

    assert.equal(document.title, `${path.basename(filePath)} — ${path.basename(projectPath)}`);
    assert.ok(
      setRepresentedFilename.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [filePath]),
      ),
    );

    editor.getBuffer().setPath(renamedPath);

    assert.equal(document.title, `renamed.js — ${path.basename(projectPath)}`);
    assert.ok(
      setRepresentedFilename.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [renamedPath]),
      ),
    );

    lumine.config.set("window-title.template", "Full Path");
    assert.equal(document.title, renamedPath);

    lumine.config.set("window-title.template", "File");
    assert.equal(document.title, "renamed.js");

    lumine.config.set("window-title.template", "Project");
    assert.equal(document.title, path.basename(projectPath));

    lumine.config.set("window-title.template", "Project and File");
    assert.equal(document.title, `${path.basename(projectPath)} — renamed.js`);
  });

  it("updates when project paths change", async () => {
    const firstProjectPath = os.tmpdir();
    const secondProjectPath = path.resolve(__dirname, "../../../..");
    lumine.project.setPaths([firstProjectPath]);
    await activate("{{ projectName }} ({{ projectCount }})");

    assert.equal(document.title, `${path.basename(firstProjectPath)} (1)`);

    lumine.project.setPaths([secondProjectPath, firstProjectPath]);

    assert.equal(document.title, `${path.basename(secondProjectPath)} (2)`);
    assert.ok(
      setRepresentedFilename.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [secondProjectPath]),
      ),
    );
  });

  it("activates and deactivates when the core has no URI-change event", async () => {
    const subscribe = lumine.workspace.onDidChangePaneItemURI;
    lumine.workspace.onDidChangePaneItemURI = undefined;
    try {
      await activate("{{ appName }}");
      assert.equal(document.title, "Lumine");
      await lumine.packages.deactivatePackage("window-title");
    } finally {
      lumine.workspace.onDidChangePaneItemURI = subscribe;
    }
  });

  it("omits the project-and-file separator when there is no file", async () => {
    const projectPath = path.resolve(__dirname, "../..");
    lumine.project.setPaths([projectPath]);
    lumine.config.set("window-title.template", "Project and File");

    await lumine.packages.activatePackage("window-title");

    assert.equal(document.title, path.basename(projectPath));
  });

  it("updates for pane items with a title API and removes their listener on deactivation", async () => {
    let itemTitle = "Titled Item";
    const emitter = new Emitter();
    const item = {
      element: document.createElement("div"),
      canCopy: () => false,
      getTitle: () => itemTitle,
      onDidChangeTitle: (callback) => emitter.on("did-change-title", callback),
    };

    await activate("{{ fileName }}");
    lumine.workspace.getActivePane().activateItem(item);

    assert.equal(document.title, "Titled Item");

    itemTitle = "Renamed Item";
    emitter.emit("did-change-title");

    assert.equal(document.title, "Renamed Item");

    await lumine.packages.deactivatePackage("window-title");
    itemTitle = "Ignored Title";
    emitter.emit("did-change-title");

    assert.equal(document.title, "Lumine");
    assert.ok(
      setRepresentedFilename.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [""])),
    );
  });

  it("uses the Lumine fallback for empty and invalid templates", async () => {
    await activate("");
    assert.equal(document.title, "Lumine");

    lumine.config.set("window-title.custom", "{% if projectTitle %}");
    assert.equal(document.title, "Lumine");
  });

  it("picks up a repository discovered after the active file's title was rendered", async (t) => {
    const editor = await lumine.workspace.open(__filename);
    let repository = null;
    t.mock.method(lumine.repositories, "getForPath", () => repository);
    t.mock.method(lumine.repositories, "resolveForPath", async () => repository);
    t.mock.method(lumine.repositories, "retain", () => new Disposable());
    await activate("{{ fileName }} {{ gitHead }}");
    repository = {
      getShortHead: () => "new-branch",
      getStatusSnapshot: () => ({ initialized: true }),
      onDidChangeStatusSnapshot: () => new Disposable(),
      onDidDestroy: () => new Disposable(),
    };
    lumine.repositories.emitter.emit("did-change", {});
    assert.equal(document.title, `${path.basename(editor.getPath())} new-branch`);
  });

  it("rebinds repository status when the active item changes resource", async (t) => {
    await activate("{{ fileName }} {{ gitHead }}");
    const first = new Emitter();
    const second = new Emitter();
    const resource = new Emitter();
    let filePath = path.join(os.tmpdir(), "first.png");
    let branch = "first-branch";
    const firstDisposed = t.mock.fn();
    const repositories = [
      {
        getShortHead: () => "first-branch",
        onDidChangeStatusSnapshot(callback) {
          const subscription = first.on("status", callback);
          return new Disposable(() => {
            subscription.dispose();
            firstDisposed();
          });
        },
      },
      {
        getShortHead: () => branch,
        onDidChangeStatusSnapshot: (callback) => second.on("status", callback),
      },
    ];
    t.mock.method(lumine.repositories, "observeForPath", (getPath, callback) => {
      callback(filePath.endsWith("first.png") ? repositories[0] : repositories[1], {
        path: getPath(),
        ready: true,
      });
      return new Disposable();
    });
    const item = {
      element: document.createElement("div"),
      canCopy: () => false,
      getTitle: () => path.basename(filePath),
      getPath: () => filePath,
      getURI: () => filePath,
      onDidChangeURI: (callback) => resource.on("uri", callback),
    };
    await lumine.workspace.open(item, { pending: true });
    assert.equal(document.title, "first.png first-branch");

    const oldURI = filePath;
    filePath = path.join(os.tmpdir(), "second.png");
    branch = "second-branch";
    resource.emit("uri", { oldURI, newURI: filePath });
    assert.ok(firstDisposed.mock.callCount() > 0);
    assert.equal(document.title, "second.png second-branch");
    assert.ok(
      setRepresentedFilename.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [filePath]),
      ),
    );

    branch = "updated-branch";
    second.emit("status");
    assert.equal(document.title, "second.png updated-branch");
    first.dispose();
    second.dispose();
    resource.dispose();
  });

  it("releases Git status subscriptions when the template stops using the branch", async (t) => {
    const observers = [];
    const observe = t.mock.method(lumine.repositories, "observeForPath", (_path, callback) => {
      const dispose = t.mock.fn();
      observers.push({ callback, dispose });
      return new Disposable(dispose);
    });
    const pack = await activate("{{ appName }}");
    assert.equal(observe.mock.callCount(), 0);
    lumine.config.set("window-title.custom", "{{ gitHead }}");
    assert.equal(observers.length, 1);
    const retired = observers[0];
    const subscribe = t.mock.fn(() => new Disposable());
    const repository = { getShortHead: () => "branch", onDidChangeStatusSnapshot: subscribe };
    retired.callback(repository, {});
    assert.equal(document.title, "branch");
    lumine.config.set("window-title.template", "File");
    assert.equal(retired.dispose.mock.callCount(), 1);
    retired.callback(repository, {});
    assert.equal(subscribe.mock.callCount(), 1);
    assert.equal(pack.mainModule.currentRepository(), null);
    assert.equal(document.title, "Lumine");
  });

  it("cancels unused title requests and never indexes through a private picker method", async (t) => {
    const pack = await activate("{{ projectTitle }}");
    const provider = projectProvider("Selected");
    const getter = t.mock.method(provider, "getCurrentProject");
    const pending = Promise.withResolvers();
    provider.ensureIndex.mock.mockImplementation(() => pending.promise);
    const edge = publish(provider);
    const { signal } = provider.ensureIndex.mock.calls.at(0).arguments[0];
    assert.equal(document.title, "Selected");
    lumine.config.set("window-title.template", "File");
    assert.equal(signal.aborted, true);
    getter.mock.resetCalls();
    const update = t.mock.method(pack.mainModule, "updateTitle");
    provider.change();
    assert.equal(update.mock.callCount(), 0);
    assert.equal(getter.mock.callCount(), 0);
    const error = t.mock.method(console, "error", () => {});
    pending.reject(new Error("retired scan"));
    await Promise.resolve();
    assert.equal(error.mock.callCount(), 0);
    provider.ensureIndex.mock.mockImplementation(async () => {});
    lumine.config.set("window-title.template", "Project");
    assert.equal(provider.ensureIndex.mock.callCount(), 2);
    assert.equal(document.title, "Selected");
    edge.dispose();
    assert.notEqual(document.title, "Selected");
  });

  it("updates when the current project-list project changes", async () => {
    const pack = await activate("{{ projectTitle }}");
    let currentProject = { title: "First Project" };
    let didChangeCurrentProject;
    const service = {
      getCurrentProject: () => currentProject,
      onDidChangeCurrentProject(callback) {
        didChangeCurrentProject = callback;
        return new Disposable();
      },
    };
    const serviceDisposable = pack.mainModule.consumeProjectList(service);

    assert.equal(document.title, "First Project");

    currentProject = { title: "Second Project" };
    didChangeCurrentProject();

    assert.equal(document.title, "Second Project");

    serviceDisposable.dispose();
    assert.equal(document.title, "Lumine");
  });

  it("renders a named project at startup with the basic project-list service", async () => {
    publish({
      getCurrentProject: () => ({ title: "Saved Project" }),
      onDidChangeCurrentProject: () => new Disposable(),
      openPicker: async () => {},
    });

    await activate("{{ projectTitle }}");

    assert.equal(document.title, "Saved Project");
  });

  it("loads the saved project name at startup through Project List without opening its picker", async () => {
    const configDirectory = lumine.getConfigDirPath();
    const configPath = path.join(configDirectory, "projects.json");
    const previousConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath) : null;
    const previousPaths = lumine.project.getPaths();
    const projectPath = fs.realpathSync.native(
      fs.mkdtempSync(path.join(configDirectory, "named-project-")),
    );
    const title = "Saved Project Title";
    try {
      fs.writeFileSync(configPath, JSON.stringify([{ title, paths: [projectPath] }]));
      lumine.project.setPaths([projectPath]);
      lumine.config.set("project-list.useCache", false);
      lumine.config.unset("window-title.template");

      const pack = await lumine.packages.activatePackage("project-list");
      const { projectList } = pack.mainModule;
      assert.equal(projectList.getCurrentProject(), null);

      await lumine.packages.activatePackage("window-title");
      assert.equal(lumine.config.get("window-title.template"), "Project and File");
      await conditionPromise(() => document.title === title, "the saved project window title");
      assert.equal(projectList.getCurrentProject()?.title, title);
      assert.equal(projectList.windowLists.size, 0);
    } finally {
      await lumine.packages.deactivatePackage("window-title");
      await lumine.packages.deactivatePackage("project-list");
      lumine.config.unset("project-list.useCache");
      lumine.project.setPaths(previousPaths);
      await lumine.fileWatchClient.settlePendingTeardown();
      if (previousConfig) fs.writeFileSync(configPath, previousConfig);
      else fs.rmSync(configPath, { force: true });
      fs.rmdirSync(projectPath);
    }
  });

  it("indexes a replacement provider and keeps it when the older edge retires", async () => {
    await activate("{{ projectTitle }}");
    const first = projectProvider("First");
    const second = projectProvider("Second");
    const older = publish(first);
    publish(second);
    assert.equal(first.ensureIndex.mock.callCount(), 1);
    assert.equal(second.ensureIndex.mock.callCount(), 1);
    older.dispose();
    assert.equal(document.title, "Second");
    first.change();
    assert.equal(document.title, "Second");
  });

  it("falls back to the remaining provider without indexing it twice", async () => {
    await activate("{{ projectTitle }}");
    const first = projectProvider("First");
    publish(first);
    const newest = publish(projectProvider("Second"));
    newest.dispose();
    assert.equal(document.title, "First");
    assert.equal(first.ensureIndex.mock.callCount(), 1);
  });

  it("shares duplicate payload subscriptions until the last edge retires", async (t) => {
    const pack = await activate("{{ projectTitle }}");
    const provider = projectProvider("Shared");
    const first = publish(provider);
    const second = publish(provider);
    assert.equal(provider.onDidChangeCurrentProject.mock.callCount(), 1);
    assert.equal(provider.ensureIndex.mock.callCount(), 1);
    const [{ signal }] = provider.ensureIndex.mock.calls.at(-1).arguments;
    first.dispose();
    assert.equal(signal.aborted, false);
    assert.equal(document.title, "Shared");
    const update = t.mock.method(pack.mainModule, "updateTitle");
    provider.change();
    assert.equal(update.mock.callCount(), 1);
    second.dispose();
    assert.equal(signal.aborted, true);
    assert.equal(document.title, "Lumine");
    update.mock.resetCalls();
    provider.change();
    assert.equal(update.mock.callCount(), 0);
  });

  it("releases manual edges at deactivation and ignores them in the next activation", async (t) => {
    let pack = await activate("{{ projectTitle }}");
    const provider = projectProvider("Shared");
    const old = pack.mainModule.consumeProjectList(provider);
    services.add(old);
    await lumine.packages.deactivatePackage("window-title");
    pack = await activate("{{ projectTitle }}");
    services.add(pack.mainModule.consumeProjectList(provider));
    old.dispose();
    assert.equal(document.title, "Shared");
    const update = t.mock.method(pack.mainModule, "updateTitle");
    provider.change();
    assert.equal(update.mock.callCount(), 1);
  });

  it("disposes a listener returned after a synchronous deactivation", async (t) => {
    const pack = await activate("{{ projectTitle }}");
    const disposed = t.mock.fn();
    const provider = projectProvider("Retired");
    provider.onDidChangeCurrentProject.mock.mockImplementation(() => {
      pack.mainModule.deactivate();
      return new Disposable(disposed);
    });
    services.add(pack.mainModule.consumeProjectList(provider));
    assert.equal(disposed.mock.callCount(), 1);
    assert.equal(document.title, "Lumine");
  });

  it("restores the live provider when a replacement subscription fails", async () => {
    const pack = await activate("{{ projectTitle }}");
    publish(projectProvider("First"));
    const provider = projectProvider("Broken");
    provider.onDidChangeCurrentProject.mock.mockImplementation(() => {
      throw new Error("subscription failed");
    });
    assert.throws(
      () => pack.mainModule.consumeProjectList(provider),
      (error) => error instanceof Error && error.message === "subscription failed",
    );
    assert.equal(document.title, "First");
  });

  it("retains the newest provider consumed during another provider's subscription", async () => {
    const pack = await activate("{{ projectTitle }}");
    const older = projectProvider("Older");
    const newer = projectProvider("Newer");
    older.onDidChangeCurrentProject.mock.mockImplementation(() => {
      services.add(pack.mainModule.consumeProjectList(newer));
      return new Disposable();
    });
    services.add(pack.mainModule.consumeProjectList(older));
    assert.equal(document.title, "Newer");
    assert.equal(newer.ensureIndex.mock.callCount(), 1);
    assert.equal(older.ensureIndex.mock.callCount(), 0);
  });
});
