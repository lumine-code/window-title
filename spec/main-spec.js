const fs = require("node:fs");
const os = require("os");
const path = require("path");
const { CompositeDisposable, Disposable, Emitter } = require("lumine");

describe("Window Title package", () => {
  let setRepresentedFilename;
  let services;

  beforeEach(() => {
    document.title = "Lumine";
    services = new CompositeDisposable();
    setRepresentedFilename = spyOn(
      lumine.applicationDelegate,
      "setRepresentedFilename",
    ).and.callFake(() => {});
  });

  afterEach(() => services.dispose());

  function projectProvider(title) {
    const emitter = new Emitter();
    const provider = {
      getCurrentProject: () => ({ title }),
      onDidChangeCurrentProject: jasmine
        .createSpy("subscribe")
        .and.callFake((callback) => emitter.on("change", callback)),
      ensureIndex: jasmine.createSpy("index").and.resolveTo(),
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

    expect(document.title).toBe(`${path.basename(filePath)} — ${path.basename(projectPath)}`);
    expect(setRepresentedFilename).toHaveBeenCalledWith(filePath);

    editor.getBuffer().setPath(renamedPath);

    expect(document.title).toBe(`renamed.js — ${path.basename(projectPath)}`);
    expect(setRepresentedFilename).toHaveBeenCalledWith(renamedPath);

    lumine.config.set("window-title.template", "Full Path");
    expect(document.title).toBe(renamedPath);

    lumine.config.set("window-title.template", "File");
    expect(document.title).toBe("renamed.js");

    lumine.config.set("window-title.template", "Project");
    expect(document.title).toBe(path.basename(projectPath));

    lumine.config.set("window-title.template", "Project and File");
    expect(document.title).toBe(`${path.basename(projectPath)} — renamed.js`);
  });

  it("updates when project paths change", async () => {
    const firstProjectPath = os.tmpdir();
    const secondProjectPath = path.resolve(__dirname, "../../..");
    lumine.project.setPaths([firstProjectPath]);
    await activate("{{ projectName }} ({{ projectCount }})");

    expect(document.title).toBe(`${path.basename(firstProjectPath)} (1)`);

    lumine.project.setPaths([secondProjectPath, firstProjectPath]);

    expect(document.title).toBe(`${path.basename(secondProjectPath)} (2)`);
    expect(setRepresentedFilename).toHaveBeenCalledWith(secondProjectPath);
  });

  it("activates and deactivates when the core has no URI-change event", async () => {
    const subscribe = lumine.workspace.onDidChangePaneItemURI;
    lumine.workspace.onDidChangePaneItemURI = undefined;
    try {
      await activate("{{ appName }}");
      expect(document.title).toBe("Lumine");
      await lumine.packages.deactivatePackage("window-title");
    } finally {
      lumine.workspace.onDidChangePaneItemURI = subscribe;
    }
  });

  it("omits the project-and-file separator when there is no file", async () => {
    const projectPath = path.resolve(__dirname, "..");
    lumine.project.setPaths([projectPath]);
    lumine.config.set("window-title.template", "Project and File");

    await lumine.packages.activatePackage("window-title");

    expect(document.title).toBe(path.basename(projectPath));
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

    expect(document.title).toBe("Titled Item");

    itemTitle = "Renamed Item";
    emitter.emit("did-change-title");

    expect(document.title).toBe("Renamed Item");

    await lumine.packages.deactivatePackage("window-title");
    itemTitle = "Ignored Title";
    emitter.emit("did-change-title");

    expect(document.title).toBe("Lumine");
    expect(setRepresentedFilename).toHaveBeenCalledWith("");
  });

  it("uses the Lumine fallback for empty and invalid templates", async () => {
    await activate("");
    expect(document.title).toBe("Lumine");

    lumine.config.set("window-title.custom", "{% if projectTitle %}");
    expect(document.title).toBe("Lumine");
  });

  it("picks up a repository discovered after the active file's title was rendered", async () => {
    const editor = await lumine.workspace.open(__filename);
    let repository = null;
    spyOn(lumine.repositories, "getForPath").and.callFake(() => repository);
    spyOn(lumine.repositories, "resolveForPath").and.callFake(async () => repository);
    spyOn(lumine.repositories, "retain").and.callFake(() => new Disposable());
    await activate("{{ fileName }} {{ gitHead }}");
    repository = {
      getShortHead: () => "new-branch",
      getStatusSnapshot: () => ({ initialized: true }),
      onDidChangeStatusSnapshot: () => new Disposable(),
      onDidDestroy: () => new Disposable(),
    };
    lumine.repositories.emitter.emit("did-change", {});
    expect(document.title).toBe(`${path.basename(editor.getPath())} new-branch`);
  });

  it("rebinds repository status when the active item changes resource", async () => {
    await activate("{{ fileName }} {{ gitHead }}");
    const first = new Emitter();
    const second = new Emitter();
    const resource = new Emitter();
    let filePath = path.join(os.tmpdir(), "first.png");
    let branch = "first-branch";
    const firstDisposed = jasmine.createSpy("first repository disposed");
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
    spyOn(lumine.repositories, "observeForPath").and.callFake((getPath, callback) => {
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
    expect(document.title).toBe("first.png first-branch");

    const oldURI = filePath;
    filePath = path.join(os.tmpdir(), "second.png");
    branch = "second-branch";
    resource.emit("uri", { oldURI, newURI: filePath });
    expect(firstDisposed).toHaveBeenCalled();
    expect(document.title).toBe("second.png second-branch");
    expect(setRepresentedFilename).toHaveBeenCalledWith(filePath);

    branch = "updated-branch";
    second.emit("status");
    expect(document.title).toBe("second.png updated-branch");
    first.dispose();
    second.dispose();
    resource.dispose();
  });

  it("releases Git status subscriptions when the template stops using the branch", async () => {
    const observers = [];
    const observe = spyOn(lumine.repositories, "observeForPath").and.callFake((_path, callback) => {
      const dispose = jasmine.createSpy("release Git observer");
      observers.push({ callback, dispose });
      return new Disposable(dispose);
    });
    const pack = await activate("{{ appName }}");
    expect(observe).not.toHaveBeenCalled();
    lumine.config.set("window-title.custom", "{{ gitHead }}");
    expect(observers).toHaveSize(1);
    const retired = observers[0];
    const subscribe = jasmine.createSpy("status subscription").and.returnValue(new Disposable());
    const repository = { getShortHead: () => "branch", onDidChangeStatusSnapshot: subscribe };
    retired.callback(repository, {});
    expect(document.title).toBe("branch");
    lumine.config.set("window-title.template", "File");
    expect(retired.dispose).toHaveBeenCalledTimes(1);
    retired.callback(repository, {});
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(pack.mainModule.currentRepository()).toBeNull();
    expect(document.title).toBe("Lumine");
  });

  it("cancels unused title requests and never indexes through a private picker method", async () => {
    const pack = await activate("{{ projectTitle }}");
    const provider = projectProvider("Selected");
    const getter = spyOn(provider, "getCurrentProject").and.callThrough();
    const pending = Promise.withResolvers();
    provider.ensureIndex.and.returnValue(pending.promise);
    const edge = publish(provider);
    const { signal } = provider.ensureIndex.calls.first().args[0];
    expect(document.title).toBe("Selected");
    lumine.config.set("window-title.template", "File");
    expect(signal.aborted).toBeTrue();
    getter.calls.reset();
    const update = spyOn(pack.mainModule, "updateTitle").and.callThrough();
    provider.change();
    expect(update).not.toHaveBeenCalled();
    expect(getter).not.toHaveBeenCalled();
    const error = spyOn(console, "error");
    pending.reject(new Error("retired scan"));
    await Promise.resolve();
    expect(error).not.toHaveBeenCalled();
    provider.ensureIndex.and.resolveTo();
    lumine.config.set("window-title.template", "Project");
    expect(provider.ensureIndex).toHaveBeenCalledTimes(2);
    expect(document.title).toBe("Selected");
    edge.dispose();
    expect(document.title).not.toBe("Selected");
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

    expect(document.title).toBe("First Project");

    currentProject = { title: "Second Project" };
    didChangeCurrentProject();

    expect(document.title).toBe("Second Project");

    serviceDisposable.dispose();
    expect(document.title).toBe("Lumine");
  });

  it("renders a named project at startup with the basic project-list service", async () => {
    publish({
      getCurrentProject: () => ({ title: "Saved Project" }),
      onDidChangeCurrentProject: () => new Disposable(),
      openPicker: async () => {},
    });

    await activate("{{ projectTitle }}");

    expect(document.title).toBe("Saved Project");
  });

  it("loads the saved project name at startup through Project List without opening its picker", async () => {
    jasmine.useRealClock();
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
      expect(projectList.getCurrentProject()).toBeNull();

      await lumine.packages.activatePackage("window-title");
      expect(lumine.config.get("window-title.template")).toBe("Project and File");
      await conditionPromise(() => document.title === title, "the saved project window title");
      expect(projectList.getCurrentProject()?.title).toBe(title);
      expect(projectList.windowLists.size).toBe(0);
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
    expect(first.ensureIndex).toHaveBeenCalledTimes(1);
    expect(second.ensureIndex).toHaveBeenCalledTimes(1);
    older.dispose();
    expect(document.title).toBe("Second");
    first.change();
    expect(document.title).toBe("Second");
  });

  it("falls back to the remaining provider without indexing it twice", async () => {
    await activate("{{ projectTitle }}");
    const first = projectProvider("First");
    publish(first);
    const newest = publish(projectProvider("Second"));
    newest.dispose();
    expect(document.title).toBe("First");
    expect(first.ensureIndex).toHaveBeenCalledTimes(1);
  });

  it("shares duplicate payload subscriptions until the last edge retires", async () => {
    const pack = await activate("{{ projectTitle }}");
    const provider = projectProvider("Shared");
    const first = publish(provider);
    const second = publish(provider);
    expect(provider.onDidChangeCurrentProject).toHaveBeenCalledTimes(1);
    expect(provider.ensureIndex).toHaveBeenCalledTimes(1);
    const [{ signal }] = provider.ensureIndex.calls.mostRecent().args;
    first.dispose();
    expect(signal.aborted).toBeFalse();
    expect(document.title).toBe("Shared");
    const update = spyOn(pack.mainModule, "updateTitle").and.callThrough();
    provider.change();
    expect(update).toHaveBeenCalledTimes(1);
    second.dispose();
    expect(signal.aborted).toBeTrue();
    expect(document.title).toBe("Lumine");
    update.calls.reset();
    provider.change();
    expect(update).not.toHaveBeenCalled();
  });

  it("releases manual edges at deactivation and ignores them in the next activation", async () => {
    let pack = await activate("{{ projectTitle }}");
    const provider = projectProvider("Shared");
    const old = pack.mainModule.consumeProjectList(provider);
    services.add(old);
    await lumine.packages.deactivatePackage("window-title");
    pack = await activate("{{ projectTitle }}");
    services.add(pack.mainModule.consumeProjectList(provider));
    old.dispose();
    expect(document.title).toBe("Shared");
    const update = spyOn(pack.mainModule, "updateTitle").and.callThrough();
    provider.change();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("disposes a listener returned after a synchronous deactivation", async () => {
    const pack = await activate("{{ projectTitle }}");
    const disposed = jasmine.createSpy("disposed");
    const provider = projectProvider("Retired");
    provider.onDidChangeCurrentProject.and.callFake(() => {
      pack.mainModule.deactivate();
      return new Disposable(disposed);
    });
    services.add(pack.mainModule.consumeProjectList(provider));
    expect(disposed).toHaveBeenCalledTimes(1);
    expect(document.title).toBe("Lumine");
  });

  it("restores the live provider when a replacement subscription fails", async () => {
    const pack = await activate("{{ projectTitle }}");
    publish(projectProvider("First"));
    const provider = projectProvider("Broken");
    provider.onDidChangeCurrentProject.and.throwError("subscription failed");
    expect(() => pack.mainModule.consumeProjectList(provider)).toThrowError("subscription failed");
    expect(document.title).toBe("First");
  });

  it("retains the newest provider consumed during another provider's subscription", async () => {
    const pack = await activate("{{ projectTitle }}");
    const older = projectProvider("Older");
    const newer = projectProvider("Newer");
    older.onDidChangeCurrentProject.and.callFake(() => {
      services.add(pack.mainModule.consumeProjectList(newer));
      return new Disposable();
    });
    services.add(pack.mainModule.consumeProjectList(older));
    expect(document.title).toBe("Newer");
    expect(newer.ensureIndex).toHaveBeenCalledTimes(1);
    expect(older.ensureIndex).not.toHaveBeenCalled();
  });
});
