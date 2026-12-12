const { CompositeDisposable, Disposable } = require("lumine");
const path = require("path");

let templateEngine = null;
let templateEnginePromise = null;

const presetTemplates = Object.freeze({
  Project: "{% if projectTitle %}{{ projectTitle }}{% else %}{{ projectName }}{% endif %}",
  File: "{{ fileName }}",
  "Project and File":
    "{% if projectTitle %}{{ projectTitle }}{% else %}{{ projectName }}{% endif %}{% if fileName %} — {{ fileName }}{% endif %}",
  "Full Path": "{{ filePath }}",
});
const presetRenderers = Object.freeze({
  Project: ({ projectTitle, projectName }) => projectTitle || projectName,
  File: ({ fileName }) => fileName,
  "Project and File": ({ projectTitle, projectName, fileName }) =>
    [projectTitle || projectName, fileName].filter(Boolean).join(" — "),
  "Full Path": ({ filePath }) => filePath,
});

module.exports = {
  activate() {
    const generation = (this.activationGeneration || 0) + 1;
    this.activationGeneration = generation;
    this.active = true;
    this.windows = new Map();
    this.initialized = false;
    this.templateSelection = lumine.config.get("window-title.template") || "";
    this.customTemplate = lumine.config.get("window-title.custom") || "";
    this.template = "";
    this.usesGitHead = false;
    this.usesProjectTitle = false;
    this.parsedTemplate = null;
    this.presetRenderer = null;
    this.projectList = null;
    this.projectListProviders = new Map();
    this.currentProjectListRecord = null;

    this.disposables = new CompositeDisposable(
      lumine.config.onDidChange("window-title.template", ({ newValue }) => {
        this.templateSelection = newValue || "";
        if (this.initialized) this.updateTemplate();
      }),
      lumine.config.onDidChange("window-title.custom", ({ newValue }) => {
        this.customTemplate = newValue || "";
        if (this.initialized && this.templateSelection === "Custom") this.updateTemplate();
      }),
    );

    // Parsing Liquid pulls in its tokenizer and parser. The listeners above are
    // the synchronous bootstrap contract; compile and render the initial title
    // after the activation batch, with a generation guard for reloads.
    queueMicrotask(() => {
      if (!this.active || this.activationGeneration !== generation) return;
      this.initialized = true;
      const Controller = require("./window-title-controller");
      this.disposables.add(
        lumine.workspace.observeWindows((window) => {
          const controller = new Controller(this, window);
          this.windows.set(window, controller);
          controller.subscribeToActiveItem();
        }),
      );
      this.updateTemplate();
    });
  },

  updateTemplate() {
    const version = (this.templateVersion ?? 0) + 1;
    this.templateVersion = version;
    const generation = this.activationGeneration;
    this.template =
      presetTemplates[this.templateSelection] ||
      (this.templateSelection === "Custom" ? this.customTemplate : this.templateSelection);
    this.presetRenderer = presetRenderers[this.templateSelection] || null;
    this.parsedTemplate = null;
    this.usesProjectTitle = this.template.includes("projectTitle");
    const usesGitHead = this.template.includes("gitHead");
    if (this.usesGitHead !== usesGitHead) {
      this.usesGitHead = usesGitHead;
      for (const controller of this.windows.values()) controller.bindRepository();
    }
    void this.requestProjectListIndex();
    if (this.presetRenderer || !this.template.trim()) {
      this.updateTitle();
      return;
    }
    const isCurrent = () =>
      this.active && this.activationGeneration === generation && this.templateVersion === version;
    const warn = (error) => {
      if (!isCurrent()) return;
      lumine.notifications.addWarning("window-title: invalid template", {
        detail: error.message || String(error),
      });
    };
    const compile = (engine) => {
      if (!isCurrent()) return;
      try {
        this.parsedTemplate = engine.parse(this.template);
      } catch (error) {
        warn(error);
      }
      this.updateTitle();
    };
    if (templateEngine) return compile(templateEngine);
    this.updateTitle();
    return this.ensureTemplateEngine().then(compile, warn);
  },

  importTemplateEngine() {
    return import("liquidjs");
  },

  ensureTemplateEngine() {
    if (!templateEnginePromise) {
      templateEnginePromise = this.importTemplateEngine()
        .then((module) => {
          const { Liquid } = module.default ?? module;
          templateEngine = new Liquid({ jsTruthy: true });
          return templateEngine;
        })
        .catch((error) => {
          templateEnginePromise = null;
          throw error;
        });
    }
    return templateEnginePromise;
  },

  deactivate() {
    this.activationGeneration = (this.activationGeneration || 0) + 1;
    this.active = false;
    this.initialized = false;
    const providers = [...(this.projectListProviders?.values() ?? [])];
    this.projectListProviders?.clear();
    this.currentProjectListRecord = null;
    this.projectList = null;
    for (const record of providers) {
      record.indexRequest?.abort();
      record.subscription?.dispose();
    }
    this.disposables?.dispose();
    for (const controller of [...(this.windows?.values() ?? [])]) controller.destroy();
    this.windows?.clear();
    this.setDefaultTitle();
  },

  // Resolve the repository whose branch the title reflects, mirroring the
  // lookup in variables().
  currentRepository(window = lumine.workspace.getMainWindow()) {
    return this.windows.get(window)?.repository ?? null;
  },

  consumeProjectList(projectList) {
    if (!this.active) return new Disposable();
    const providers = this.projectListProviders;
    let record = providers.get(projectList);
    if (record) {
      record.references++;
    } else {
      record = { provider: projectList, references: 1, indexRequest: null, subscription: null };
      providers.set(projectList, record);
      this.currentProjectListRecord = record;
      this.projectList = projectList;
      try {
        const subscription = projectList.onDidChangeCurrentProject(() => {
          if (this.initialized && this.usesProjectTitle && this.currentProjectListRecord === record)
            this.updateTitle();
        });
        if (providers.get(projectList) === record) record.subscription = subscription;
        else subscription.dispose();
      } catch (error) {
        if (providers.get(projectList) === record) providers.delete(projectList);
        if (this.projectListProviders === providers && this.currentProjectListRecord === record) {
          this.selectProjectList([...providers.values()].at(-1) ?? null);
        }
        throw error;
      }
    }
    if (
      this.active &&
      this.projectListProviders === providers &&
      providers.get(projectList) === record &&
      this.currentProjectListRecord === record
    ) {
      this.selectProjectList(record);
    }
    return new Disposable(() => {
      if (providers.get(projectList) !== record || --record.references > 0) return;
      providers.delete(projectList);
      record.indexRequest?.abort();
      record.subscription?.dispose();
      if (this.projectListProviders === providers && this.currentProjectListRecord === record) {
        this.selectProjectList([...providers.values()].at(-1) ?? null);
      }
    });
  },

  selectProjectList(record) {
    this.currentProjectListRecord = record;
    this.projectList = record?.provider ?? null;
    if (this.initialized && this.usesProjectTitle) {
      void this.requestProjectListIndex();
      this.updateTitle();
    }
  },

  updateTitle() {
    if (!this.active) {
      this.setDefaultTitle();
      return;
    }
    if (!this.initialized) return;
    for (const controller of this.windows.values()) controller.update();
  },

  setDefaultTitle() {
    for (const window of lumine.workspace.getWindows()) {
      if (window.getDocument()) window.getDocument().title = "Lumine";
    }
    lumine.applicationDelegate?.setRepresentedFilename?.("");
  },

  representedFilename(window = lumine.workspace.getMainWindow()) {
    const activeItem = window.getEditorContainer().getActivePaneItem();
    const itemPath = activeItem?.getPath?.();
    return itemPath || lumine.project.getPaths()[0] || "";
  },

  async requestProjectListIndex() {
    if (!this.usesProjectTitle) {
      for (const provider of this.projectListProviders.values()) {
        const request = provider.indexRequest;
        provider.indexRequest = null;
        request?.abort();
      }
      return;
    }
    const record = this.currentProjectListRecord;
    if (!record || record.indexRequest || typeof record.provider.ensureIndex !== "function") return;

    const request = new AbortController();
    record.indexRequest = request;
    try {
      await record.provider.ensureIndex({ signal: request.signal });
    } catch (error) {
      if (request.signal.aborted) return;
      record.indexRequest = null;
      console.error("Unable to load project titles for the window title", error);
    }
  },

  render(window = lumine.workspace.getMainWindow()) {
    if (!this.presetRenderer && !this.parsedTemplate) {
      return null;
    }
    let title;
    try {
      const variables = this.variables(window);
      title = this.presetRenderer
        ? this.presetRenderer(variables)
        : templateEngine.renderSync(this.parsedTemplate, variables);
    } catch {
      // a template that fails at render time falls back to the application title
      return null;
    }
    if (this.presetRenderer) return title || null;
    title = title
      .replace(/\[\s*\]|\(\s*\)/g, "")
      .replace(/\s{2,}/g, " ")
      .replace(/^[\s\-–—|:·]+|[\s\-–—|:·]+$/g, "");
    return title || null;
  },

  variables(window = lumine.workspace.getMainWindow()) {
    const activeItem = window.getEditorContainer().getActivePaneItem();
    const itemPath =
      activeItem && typeof activeItem.getPath === "function" ? activeItem.getPath() : null;
    const itemTitle =
      activeItem && typeof activeItem.getTitle === "function" ? activeItem.getTitle() : "";
    const projectPaths = lumine.project.getPaths();
    const projectPath = projectPaths[0];
    const repository = this.currentRepository(window);
    const currentProject = this.usesProjectTitle ? this.projectList?.getCurrentProject() : null;
    const relativeFilePath =
      itemPath && this.template.includes("relativeFilePath")
        ? lumine.project.relativizePath(itemPath)[1]
        : null;
    return {
      projectTitle: currentProject ? currentProject.title : "",
      projectPaths: projectPaths.join(", "),
      projectCount: projectPaths.length,
      projectName: projectPath ? path.basename(projectPath) : "",
      projectPath: projectPath || "",
      fileName: itemPath ? path.basename(itemPath) : itemTitle || "",
      filePath: itemPath || "",
      relativeFilePath: relativeFilePath || "",
      gitHead:
        repository && typeof repository.getShortHead === "function"
          ? repository.getShortHead() || ""
          : "",
      appName: lumine.application.getName(),
      devMode: lumine.window.isDevMode(),
      safeMode: lumine.window.isSafeMode(),
    };
  },
};
