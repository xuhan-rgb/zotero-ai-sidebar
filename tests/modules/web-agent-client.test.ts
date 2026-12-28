import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearWebAgentConfigCache,
  dispatchWebAgentTask,
  hideWebAccount,
  loadWebAgentConfig,
  openWebAccount,
  stopWebAgent,
  webAgentProtocolStatus,
} from "../../src/modules/web-agent-client";

afterEach(() => {
  clearWebAgentConfigCache();
  vi.unstubAllGlobals();
});

describe("Web Agent protocol health", () => {
  it("reloads a stale cached config after a local runtime install", async () => {
    vi.stubGlobal("Zotero", { DataDirectory: { dir: "/data" } });
    const config = {
      token: "token",
      port: 23120,
      nodePath: "/node",
      chromePath: "/chrome",
      agentScript: "/old/agent.mjs",
      profileDir: "/profile",
      callbackUrl: "http://127.0.0.1:23119/callback",
      needsRuntimeUpdate: true,
    };
    vi.stubGlobal("IOUtils", { readUTF8: async () => JSON.stringify(config) });
    await loadWebAgentConfig();
    config.needsRuntimeUpdate = false;
    config.agentScript = "/new/agent.mjs";
    expect(await loadWebAgentConfig()).toEqual(config);
  });

  it.each(["zai", "chatglm", "deepseek"] as const)(
    "opens an account for automatic status checks without manual login mode (%s)",
    async (provider) => {
      vi.stubGlobal("Zotero", { DataDirectory: { dir: "/data" } });
      vi.stubGlobal("IOUtils", {
        readUTF8: async () =>
          JSON.stringify({
            instanceId: "fixture",
            token: "token",
            port: 23120,
            needsRuntimeUpdate: false,
            nodePath: "/node",
            chromePath: "/chrome",
            agentScript: "/agent.mjs",
            profileDir: "/profile",
            callbackUrl: "http://127.0.0.1:23119/callback",
          }),
      });
      const fetchMock = vi.fn(async (url: string, _options?: RequestInit) => ({
        ok: true,
        json: async () =>
          url.endsWith("/health")
            ? {
                ok: true,
                protocolVersion: 26,
                service: "zotero-ai-sidebar-web-agent",
                instanceId: "fixture",
              }
            : {
                ok: true,
                provider,
                configured: false,
                browserOpen: true,
                guest: false,
              },
      }));
      vi.stubGlobal("fetch", fetchMock);
      const result = await openWebAccount(provider);
      expect(result).not.toHaveProperty("manualLogin");
      const options = fetchMock.mock.calls.find(([url]) =>
        url.endsWith("/browser/open"),
      )![1];
      const body = JSON.parse(String(options?.body));
      expect(body).toEqual({ provider });
    },
  );

  it.each([
    ["zai", undefined, false],
    ["zai", "attachment", true],
    ["zai", "contextAttachment", true],
    ["zai", "referenceAttachment", true],
    ["zai", "referenceAttachments", true],
    ["zai", "tocAttachment", true],
    ["kimi", "attachment", false],
  ] as const)(
    "checks guest upload access only for Z.ai (%s, %s)",
    async (provider, field, blocked) => {
      vi.stubGlobal("Zotero", { DataDirectory: { dir: "/data" } });
      vi.stubGlobal("IOUtils", {
        readUTF8: async () =>
          JSON.stringify({
            instanceId: "fixture",
            token: "token",
            port: 23120,
            needsRuntimeUpdate: false,
            nodePath: "/node",
            chromePath: "/chrome",
            agentScript: "/agent.mjs",
            profileDir: "/profile",
            callbackUrl: "http://127.0.0.1:23119/callback",
          }),
      });
      const requests: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => {
        requests.push(url);
        return {
          ok: true,
          status: 200,
          json: async () =>
            url.endsWith("/health")
              ? {
                  ok: true,
                  protocolVersion: 26,
                  service: "zotero-ai-sidebar-web-agent",
                  instanceId: "fixture",
                }
              : {
                  ok: true,
                  configured: true,
                  guest: true,
                  provider,
                  browserOpen: true,
                },
        };
      });
      const task = dispatchWebAgentTask({
        id: "guest",
        provider,
        prompt: "hello",
        continuationPrompt: "hello",
        sessionKey: "guest",
        paperUrl: "",
        hideBrowser: true,
        ...(field
          ? {
              [field]: field === "referenceAttachments" ? [{
                kind: "text",
                path: "/tmp/context.txt",
                name: "context.txt",
                mimeType: "text/plain",
              }] : {
                kind: "text",
                path: "/tmp/context.txt",
                name: "context.txt",
                mimeType: "text/plain",
              },
            }
          : {}),
      });
      if (blocked) await expect(task).rejects.toThrow("上传附件需要登录");
      else await expect(task).resolves.toBeUndefined();
      expect(requests.some((url) => url.endsWith("/tasks"))).toBe(!blocked);
    },
  );

  it("dispatches a dedicated referenced-paper attachment beside chat history", async () => {
    vi.stubGlobal("Zotero", { DataDirectory: { dir: "/data" } });
    vi.stubGlobal("IOUtils", {
      readUTF8: async () =>
        JSON.stringify({
          instanceId: "fixture",
          token: "token",
          nodePath: "/node",
          chromePath: "/chrome",
          agentScript: "/agent.mjs",
          profileDir: "/profile",
          port: 23120,
          callbackUrl: "http://127.0.0.1:23119/callback",
          needsRuntimeUpdate: false,
        }),
    });
    let submitted: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
      if (url.endsWith("/tasks")) submitted = JSON.parse(String(options?.body));
      return {
        ok: true,
        json: async () =>
          url.endsWith("/health")
            ? {
                ok: true,
                protocolVersion: 26,
                service: "zotero-ai-sidebar-web-agent",
                instanceId: "fixture",
              }
            : { ok: true, configured: true, guest: false },
      };
    });
    await dispatchWebAgentTask({
      id: "reference",
      provider: "deepseek",
      prompt: "compare",
      continuationPrompt: "compare",
      sessionKey: "paper",
      paperUrl: "",
      hideBrowser: true,
      contextAttachment: {
        kind: "text",
        path: "/history.txt",
        name: "history.txt",
        mimeType: "text/plain",
      },
      referenceAttachments: [
        { kind: "text", path: "/reference-1.txt", name: "参考论文-SAMURAI.txt", mimeType: "text/plain" },
        { kind: "text", path: "/reference-2.txt", name: "参考论文-Another.txt", mimeType: "text/plain" },
      ],
    });
    expect(submitted?.contextAttachment).toMatchObject({ name: "history.txt" });
    expect(submitted?.referenceAttachments).toMatchObject([
      { name: "参考论文-SAMURAI.txt" },
      { name: "参考论文-Another.txt" },
    ]);
  });

  it("explains website verification and does not dispatch an unready account", async () => {
    vi.stubGlobal("Zotero", { DataDirectory: { dir: "/data" } });
    vi.stubGlobal("IOUtils", {
      readUTF8: async () =>
        JSON.stringify({
          instanceId: "fixture",
          token: "token",
          nodePath: "/node",
          chromePath: "/chrome",
          agentScript: "/agent.mjs",
          profileDir: "/profile",
          port: 23120,
          callbackUrl: "http://127.0.0.1:23119/callback",
          needsRuntimeUpdate: false,
        }),
    });
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return {
        ok: true,
        status: 200,
        json: async () =>
          url.endsWith("/health")
            ? {
                ok: true,
                protocolVersion: 26,
                service: "zotero-ai-sidebar-web-agent",
                instanceId: "fixture",
              }
            : {
                ok: true,
                configured: false,
                browserOpen: true,
                verificationRequired: true,
              },
      };
    });
    await expect(
      dispatchWebAgentTask({
        id: "glm-verification",
        provider: "chatglm",
        sessionKey: "glm",
        prompt: "test",
        continuationPrompt: "test",
        paperUrl: "",
        hideBrowser: true,
      }),
    ).rejects.toThrow("网站要求访问验证");
    expect(requests.some((url) => url.endsWith("/tasks"))).toBe(false);
  });

  it.each([true, undefined])(
    "uses the saved update result to block an unapproved package without a ZIP check or network request (%s)",
    async (needsRuntimeUpdate) => {
      vi.stubGlobal("Zotero", { DataDirectory: { dir: "/data" } });
      vi.stubGlobal("IOUtils", {
        readUTF8: async () =>
          JSON.stringify({
            token: "token",
            nodePath: "/node",
            chromePath: "/chrome",
            agentScript: "/agent.mjs",
            profileDir: "/profile",
            port: 23120,
            callbackUrl: "http://127.0.0.1:23119/callback",
            needsRuntimeUpdate,
          }),
      });
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          version: "0.1.0",
          protocolVersion: 26,
          runtimeVersion: "0.8.6",
          configured: true,
        }),
      }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(openWebAccount("deepseek")).rejects.toThrow("配套运行包");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([401, 200])(
    "checks legacy token enforcement before shutdown (unauthenticated HTTP %s)",
    async (status) => {
      const config = { token: "private-token", port: 41357 } as Awaited<
        ReturnType<typeof loadWebAgentConfig>
      >;
      const fetchMock = vi.fn(async (url: string, options: RequestInit) => {
        const authenticated = new Headers(options.headers).has("authorization");
        return {
          ok: authenticated || status === 200,
          status: url.endsWith("/shutdown")
            ? 202
            : authenticated
              ? 200
              : status,
          json: async () => ({
            ok: true,
            version: "0.1.0",
            protocolVersion: 26,
            runtimeVersion: null,
          }),
        };
      });
      vi.stubGlobal("fetch", fetchMock);
      await expect(stopWebAgent(config)).resolves.toBe(status === 401);
      expect(
        fetchMock.mock.calls.filter(([url]) => url.endsWith("/shutdown")),
      ).toHaveLength(status === 401 ? 1 : 0);
    },
  );

  it.each(["ours", "foreign", "old-instance"])(
    "only stops the Agent matching the saved identity (%s)",
    async (service) => {
      const config = {
        token: "private-token",
        instanceId: "our-instance",
        port: 41357,
      } as Awaited<ReturnType<typeof loadWebAgentConfig>>;
      const fetchMock = vi.fn(async (url: string) => ({
        ok: true,
        status: url.endsWith("/shutdown") ? 202 : 200,
        json: async () =>
          service === "foreign"
            ? { ok: true }
            : {
                ok: true,
                protocolVersion: 26,
                service: "zotero-ai-sidebar-web-agent",
                instanceId:
                  service === "ours" ? config.instanceId : "another-instance",
              },
      }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(stopWebAgent(config)).resolves.toBe(service === "ours");
      expect(
        fetchMock.mock.calls.filter(([url]) => url.endsWith("/shutdown")),
      ).toHaveLength(service === "ours" ? 1 : 0);
    },
  );

  it.each([404, 200, 401])(
    "opens accounts on the published port when the old port serves HTTP %s from another plugin",
    async (status) => {
      let savedConfig = {
        needsRuntimeUpdate: false,
        token: "test-token",
        nodePath: "/node",
        chromePath: "/chrome",
        agentScript: "/agent.mjs",
        profileDir: "/profile",
        port: 23120,
        cdpPort: 9224,
        instanceId: "previous-instance",
        callbackUrl: "http://127.0.0.1:23119/callback",
      };
      const exec = vi.fn(async (_path: string, args: string[]) => {
        savedConfig = { ...savedConfig, port: 41357, instanceId: args[2] };
        return true;
      });
      vi.stubGlobal("Zotero", {
        DataDirectory: { dir: "/zotero-data" },
        Utilities: { Internal: { exec } },
      });
      vi.stubGlobal("IOUtils", {
        readUTF8: async () => JSON.stringify(savedConfig),
      });
      const fetchMock = vi.fn(async (url: string) => {
        const address = new URL(url);
        if (address.port === "23120")
          return {
            ok: status === 200,
            status,
            json: async () => ({ ok: true }),
          };
        return {
          ok: true,
          json: async () =>
            address.pathname === "/health"
              ? {
                  ok: true,
                  protocolVersion: 26,
                  service: "zotero-ai-sidebar-web-agent",
                  instanceId: savedConfig.instanceId,
                }
              : {
                  ok: true,
                  provider: "deepseek",
                  browserOpen: true,
                  configured: true,
                },
        };
      });
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        Promise.all([openWebAccount("deepseek"), openWebAccount("deepseek")]),
      ).resolves.toEqual([
        expect.objectContaining({ configured: true }),
        expect.objectContaining({ configured: true }),
      ]);
      expect(exec).toHaveBeenCalledOnce();
      await expect(loadWebAgentConfig()).resolves.toMatchObject({
        port: 41357,
      });
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:41357/browser/open",
        expect.objectContaining({ method: "POST" }),
      );
      expect(
        fetchMock.mock.calls
          .filter(([url]) => url.includes(":23120/"))
          .every(([url]) => url.endsWith("/health")),
      ).toBe(true);
    },
  );

  it("reads the config with native Windows path separators", async () => {
    const readUTF8 = vi.fn(async () =>
      JSON.stringify({
        needsRuntimeUpdate: false,
        token: "test-token",
        nodePath: "C:\\Program Files\\nodejs\\node.exe",
        chromePath:
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        agentScript: "C:\\runtime\\agent.mjs",
        profileDir: "C:\\profile",
        port: 23120,
        callbackUrl: "http://127.0.0.1:23119/callback",
      }),
    );
    vi.stubGlobal("Zotero", {
      isWin: true,
      DataDirectory: { dir: "C:\\Users\\admin\\Zotero" },
    });
    vi.stubGlobal("IOUtils", { readUTF8 });

    await expect(loadWebAgentConfig()).resolves.toMatchObject({ port: 23120 });
    expect(readUTF8).toHaveBeenCalledWith(
      "C:\\Users\\admin\\Zotero\\zai-web-agent-config.json",
    );
  });

  it("distinguishes the current agent from a stale running process", () => {
    expect(webAgentProtocolStatus({ ok: true, protocolVersion: 26 })).toBe(
      "current",
    );
    expect(webAgentProtocolStatus({ ok: true, protocolVersion: 23 })).toBe(
      "stale",
    );
    expect(webAgentProtocolStatus({ ok: true, protocolVersion: 1 })).toBe(
      "stale",
    );
    expect(webAgentProtocolStatus({ ok: true })).toBe("stale");
    expect(webAgentProtocolStatus(null)).toBe("offline");
  });

  it("sends an authenticated hide request when account configuration closes", async () => {
    vi.stubGlobal("Zotero", { DataDirectory: { dir: "/zotero-data" } });
    vi.stubGlobal("IOUtils", {
      readUTF8: vi.fn(async () =>
        JSON.stringify({
          needsRuntimeUpdate: false,
          token: "test-token",
          nodePath: "/node",
          chromePath: "/chrome",
          agentScript: "/agent.mjs",
          profileDir: "/profile",
          port: 23120,
          callbackUrl: "http://127.0.0.1:23119/callback",
        }),
      ),
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          protocolVersion: 26,
          runtimeVersion: "0.8.6",
          version: "0.1.0",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          provider: "deepseek",
          browserOpen: true,
          configured: true,
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(hideWebAccount("deepseek")).resolves.toMatchObject({
      configured: true,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://127.0.0.1:23120/browser/hide",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ provider: "deepseek" }),
      }),
    );
  });
});
