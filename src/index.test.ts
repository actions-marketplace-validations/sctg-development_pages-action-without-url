import * as path from "node:path";

const flushPromises = () => new Promise(setImmediate);

describe("src/index.ts (Cloudflare Pages action)", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    delete process.env.GITHUB_HEAD_REF;
    delete process.env.GITHUB_REF_NAME;
  });

  test("runs Pages deployment and sets outputs (no GitHub token)", async () => {
    // prepare mocks & inputs
    const setOutput = jest.fn();
    const setFailed = jest.fn();
    const summaryWrite = jest.fn();
    const summaryAddRaw = jest.fn(() => ({ write: summaryWrite }));

    const inputValues: Record<string, string> = {
      apiToken: "api-token",
      accountId: "acct-123",
      projectName: "my-project",
      directory: "public",
      gitHubToken: "",
      branch: "feature/x",
      workingDirectory: ".",
      wranglerVersion: "4",
    };

    jest.doMock("@actions/core", () => ({
      getInput: (name: string) => inputValues[name] ?? "",
      setOutput,
      setFailed,
      summary: { addRaw: summaryAddRaw },
    }), { virtual: true });

    // mock `undici` fetch responses
    const pagesDeployment = {
      id: "dep-1",
      url: "https://example.pages.dev",
      environment: "preview",
      aliases: ["alias.pages.dev"],
      stages: [{ name: "deploy", status: "success" }],
      deployment_trigger: { metadata: { commit_hash: "abcdef0123456789" } },
    };

    const fetchMock = jest.fn((url: string) => {
      if (url.includes(`/pages/projects/${inputValues.projectName}`) && !url.includes("deployments")) {
        return Promise.resolve({ status: 200, json: async () => ({ result: { production_branch: "main" } }), text: async () => "ok" });
      }
      if (url.includes("/deployments")) {
        return Promise.resolve({ status: 200, json: async () => ({ result: [pagesDeployment] }) });
      }
      return Promise.resolve({ status: 404, text: async () => "not found" });
    });

    jest.doMock("undici", () => ({ fetch: fetchMock }));

    // mock shellac tagged template
    const shellacIn = jest.fn(() => async () => Promise.resolve());
    jest.doMock("shellac", () => ({ default: { in: shellacIn }, in: shellacIn }), { virtual: true });

    // GitHub client is not used in this test, but mock it anyway
    jest.doMock("@actions/github", () => ({ getOctokit: jest.fn(), context: { repo: { owner: "owner", repo: "repo" }, ref: "refs/heads/feature/x" } }), { virtual: true });

    // set environment to match production branch detection
    process.env.GITHUB_REF_NAME = "feature/x";

    // import module (it runs the IIFE on import)
    await import("./index");

    // wait for async tasks inside module to finish
    await flushPromises();

    // assertions
    expect(fetchMock).toHaveBeenCalled();
    expect(shellacIn).toHaveBeenCalledWith(path.join(process.cwd(), inputValues.workingDirectory));

    expect(setOutput).toHaveBeenCalledWith("id", pagesDeployment.id);
    expect(setOutput).toHaveBeenCalledWith("url", pagesDeployment.url);
    expect(setOutput).toHaveBeenCalledWith("environment", pagesDeployment.environment);
    // alias should be the first alias for preview
    expect(setOutput).toHaveBeenCalledWith("alias", pagesDeployment.aliases[0]);

    expect(summaryAddRaw).toHaveBeenCalled();
    expect(summaryWrite).toHaveBeenCalled();
    expect(setFailed).not.toHaveBeenCalled();
  });

  test("creates GitHub deployment + status when gitHubToken provided", async () => {
    jest.resetModules();

    const setOutput = jest.fn();
    const setFailed = jest.fn();
    const summaryWrite = jest.fn();
    const summaryAddRaw = jest.fn(() => ({ write: summaryWrite }));

    const inputValues: Record<string, string> = {
      apiToken: "api-token",
      accountId: "acct-123",
      projectName: "my-project",
      directory: "public",
      gitHubToken: "gh-token-xyz",
      branch: "preview-branch",
      workingDirectory: ".",
      wranglerVersion: "3",
    };

    jest.doMock("@actions/core", () => ({
      getInput: (name: string) => inputValues[name] ?? "",
      setOutput,
      setFailed,
      summary: { addRaw: summaryAddRaw },
    }), { virtual: true });

    const pagesDeployment = {
      id: "dep-2",
      url: "https://site.pages.dev",
      environment: "preview",
      aliases: [],
      stages: [{ name: "deploy", status: "success" }],
      deployment_trigger: { metadata: { commit_hash: "1234abcd" } },
    };

    const fetchMock = jest.fn((url: string) => {
      if (url.includes(`/pages/projects/${inputValues.projectName}`) && !url.includes("deployments")) {
        return Promise.resolve({ status: 200, json: async () => ({ result: { production_branch: "main" } }), text: async () => "ok" });
      }
      if (url.includes("/deployments")) {
        return Promise.resolve({ status: 200, json: async () => ({ result: [pagesDeployment] }) });
      }
      return Promise.resolve({ status: 404, text: async () => "not found" });
    });

    jest.doMock("undici", () => ({ fetch: fetchMock }));

    const shellacIn = jest.fn(() => async () => Promise.resolve());
    jest.doMock("shellac", () => ({ default: { in: shellacIn }, in: shellacIn }), { virtual: true });

    // mocks for GitHub client
    const createDeployment = jest.fn(async () => ({ status: 201, data: { id: 999 } }));
    const createDeploymentStatus = jest.fn(async () => ({}));
    const getOctokit = jest.fn(() => ({ rest: { repos: { createDeployment, createDeploymentStatus } } }));
    jest.doMock("@actions/github", () => ({ getOctokit, context: { repo: { owner: "owner", repo: "repo" }, ref: "refs/heads/feature/x" } }), { virtual: true });

    process.env.GITHUB_REF_NAME = "feature/x"; // not production branch

    await import("./index");
    await flushPromises();

    // GitHub deployment + status should have been called
    expect(getOctokit).toHaveBeenCalledWith(inputValues.gitHubToken);
    expect(createDeployment).toHaveBeenCalled();
    expect(createDeploymentStatus).toHaveBeenCalled();

    // outputs
    expect(setOutput).toHaveBeenCalledWith("id", pagesDeployment.id);
    expect(setOutput).toHaveBeenCalledWith("alias", pagesDeployment.url);
  });

  test("calls setFailed when Cloudflare project does not exist", async () => {
    jest.resetModules();

    const setOutput = jest.fn();
    const setFailed = jest.fn();

    const inputValues: Record<string, string> = {
      apiToken: "api-token",
      accountId: "acct-123",
      projectName: "missing-project",
      directory: "public",
      gitHubToken: "",
      branch: "main",
      workingDirectory: ".",
      wranglerVersion: "4",
    };

    jest.doMock("@actions/core", () => ({
      getInput: (name: string) => inputValues[name] ?? "",
      setOutput,
      setFailed,
      summary: { addRaw: jest.fn(() => ({ write: jest.fn() })) },
    }), { virtual: true });

    const fetchMock = jest.fn((url: string) => {
      if (url.includes(`/pages/projects/${inputValues.projectName}`) && !url.includes("deployments")) {
        return Promise.resolve({ status: 200, json: async () => ({ result: null }), text: async () => "null result" });
      }
      return Promise.resolve({ status: 404, text: async () => "not found" });
    });

    jest.doMock("undici", () => ({ fetch: fetchMock }));
    jest.doMock("shellac", () => ({ default: { in: jest.fn(() => async () => Promise.resolve()) }, in: jest.fn(() => async () => Promise.resolve()) }), { virtual: true });
    jest.doMock("@actions/github", () => ({ getOctokit: jest.fn(), context: { repo: { owner: "owner", repo: "repo" }, ref: "refs/heads/feature/x" } }), { virtual: true });

    process.env.GITHUB_REF_NAME = "main";

    await import("./index");
    await flushPromises();

    expect(setFailed).toHaveBeenCalledWith(
      "Failed to get Pages project, project does not exist. Check the project name or create it!"
    );
    expect(setOutput).not.toHaveBeenCalled();
  });
});
