// @ts-check

import { api } from "../api/client.js";
import { store } from "./store.js";

const SUMMARY_REFRESH_MS = 250;

/** Tools, skills and MCP servers of a session. */
export class SessionTools {
  constructor(app) {
    this.app = app;
    this.toolChains = new Map();
    this.toolGeneration = new Map();
    this.mcpChains = new Map();
    this.mcpGeneration = new Map();
  }

  /** The connection starts over, so answers still on their way no longer count. */
  retire() {
    this.toolChains.clear();
    this.toolGeneration.clear();
    this.mcpChains.clear();
    this.mcpGeneration.clear();
  }

  async toggle(sessionID, toolName, enabled) {
    this.app.inspectorState.invalidateRequest(sessionID, "config:tools");
    const current = store.getState().sessionData[sessionID]?.tools || [];
    const key = `${sessionID}:${toolName}`;
    const generation = (this.toolGeneration.get(key) || 0) + 1;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.toolGeneration.set(key, generation);
    if (current.length) {
      this.app.setSessionField(
        sessionID,
        "tools",
        current.map((tool) => tool.name === toolName ? { ...tool, enabled } : tool),
      );
    }
    const prior = this.toolChains.get(sessionID) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      try {
        const response = await api.patchTools(
          sessionID,
          enabled ? { enabled: [toolName], disabled: [] } : { enabled: [], disabled: [toolName] },
        );
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (
          this.toolGeneration.get(key) === generation &&
          Array.isArray(response.data?.enabled)
        ) {
          const effective = new Set(response.data.enabled);
          const tools = store.getState().sessionData[sessionID]?.tools || [];
          this.app.setSessionField(
            sessionID,
            "tools",
            tools.map((tool) => tool.name === toolName
              ? { ...tool, enabled: effective.has(toolName) }
              : tool),
          );
        }
        return response.data;
      } catch (error) {
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.toolGeneration.get(key) === generation) {
          await this.refreshTools(sessionID).catch(() => {});
          if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.toolChains.get(sessionID) === chained) {
        this.toolChains.delete(sessionID);
      }
    });
    this.toolChains.set(sessionID, chained);
    return chained;
  }

  async activateSkill(sessionID, skillName, prompt = null) {
    this.app.workspace.require(sessionID);
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.app.inspectorState.invalidateRequest(sessionID, "config:skills");
    const skills = store.getState().sessionData[sessionID]?.skills;
    const candidate = skills?.available?.find((skill) => skill.name === skillName) || null;
    if (skills && candidate && !(skills.active || []).some((skill) => skill.name === skillName)) {
      this.app.setSessionField(sessionID, "skills", {
        ...skills,
        active: [...(skills.active || []), { ...candidate, active: true }],
      });
    }
    try {
      const response = await api.activateSkill(sessionID, skillName, prompt);
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      if (skills && response.data?.activated) {
        const current = store.getState().sessionData[sessionID]?.skills || skills;
        this.app.setSessionField(sessionID, "skills", {
          ...current,
          active: [
            ...(current.active || []).filter((skill) => skill.name !== skillName),
            response.data.activated,
          ],
        });
      }
      return response.data;
    } catch (error) {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      await this.refreshSkills(sessionID).catch(() => {});
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      throw error;
    }
  }

  async patchMcp(sessionID, serverName, patch) {
    this.app.inspectorState.invalidateRequest(sessionID, "config:mcp");
    const current = store.getState().sessionData[sessionID]?.mcp || [];
    const key = `${sessionID}:${serverName}`;
    const generation = (this.mcpGeneration.get(key) || 0) + 1;
    const lifecycleEpoch = this.app.lifecycleEpoch;
    this.mcpGeneration.set(key, generation);
    if (current.length) {
      this.app.setSessionField(
        sessionID,
        "mcp",
        current.map((server) => server.name === serverName
          ? {
              ...server,
              ...(Object.prototype.hasOwnProperty.call(patch, "enabled") ? { enabled: patch.enabled } : {}),
              ...(Array.isArray(patch.enabledTools) ? { enabledTools: patch.enabledTools } : {}),
              ...(Array.isArray(patch.disabledTools) ? { disabledTools: patch.disabledTools } : {}),
            }
          : server),
      );
    }
    const prior = this.mcpChains.get(key) || Promise.resolve();
    const task = prior.catch(() => {}).then(async () => {
      if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
      try {
        const response = await api.patchMcp(sessionID, serverName, patch);
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.mcpGeneration.get(key) === generation) {
          this.app.schedule(`mcp:${sessionID}`, SUMMARY_REFRESH_MS, () => this.refreshMcp(sessionID));
        }
        return response.data;
      } catch (error) {
        if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        if (this.mcpGeneration.get(key) === generation) {
          await this.refreshMcp(sessionID).catch(() => {});
          if (!this.app.ownsLifecycle(lifecycleEpoch)) return null;
        }
        throw error;
      }
    });
    const chained = task.finally(() => {
      if (this.mcpChains.get(key) === chained) {
        this.mcpChains.delete(key);
      }
    });
    this.mcpChains.set(key, chained);
    return chained;
  }

  async refreshTools(sessionID) {
    return this.app.workspace.refreshTools(sessionID);
  }

  async refreshSkills(sessionID) {
    return this.app.workspace.refreshSkills(sessionID);
  }

  async refreshMcp(sessionID) {
    return this.app.workspace.refreshMcp(sessionID);
  }

  async findSkills(directory, search = "", options = {}) {
    const response = await api.skills({ directory, search: search || null }, options);
    return response.data || [];
  }

  async findServers(sessionID, directory, search = "") {
    const response = sessionID
      ? await api.sessionMcp(sessionID, false)
      : await api.mcp({ directory, includeTools: false });
    return (response.data || [])
      .filter((server) => !search || String(server.name || "").toLowerCase().includes(search.toLowerCase()))
      .map((server) => ({
        name: server.name,
        description: `${server.transport || "MCP"} · ${server.status || (server.enabled ? "enabled" : "disabled")}`,
      }));
  }
}
