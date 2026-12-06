import type { AgentOption, WorkspaceOption } from "./common";

export interface ProfileDraft {
  key: string;
  description: string;
  agentName?: string;
  agentNames?: string[];
}

export interface NotificationPreferences {
  browser: boolean;
  sound: boolean;
  permission: string;
  permissionError: string;
  soundError: string;
}

export interface AgentHubSettings {
  profileCooldowns?: Record<string, Record<string, { until: string; reason: string }>>;
  mode?: string;
  configuredEndpoint: string;
  connected: boolean;
  compatible: boolean;
  error: string;
  apiVersion: string;
  version: string;
  capabilities: string[];
  providers: AgentHubProviderInfo[];
  agents: AgentHubAgentInfo[];
  probes: AgentHubProbeInfo[];
  agentConfig?: {
    providers: AgentHubConfigProvider[];
    agents: AgentHubConfigAgent[];
  };
}

export interface AgentHubProviderInfo {
  id: string;
  name?: string;
  type?: string;
  command?: string;
}

export interface AgentHubAgentInfo {
  name: string;
  providerId?: string;
  options?: Record<string, string>;
  environment?: Record<string, string>;
  available?: boolean;
  unavailableReason?: string;
}

export interface AgentHubProbeInfo {
  providerId: string;
  type?: string;
  command?: string;
  available?: boolean;
  error?: string;
}

export interface AgentHubConfigProvider {
  id: string;
  name: string;
  type: string;
  command?: string;
}

export interface AgentHubConfigAgent {
  name: string;
  providerId: string;
  options?: Record<string, string>;
  environment?: Record<string, string>;
}

export interface SystemInfo {
  pua: {
    address: string;
    port: string;
    configPath: string;
    workspaces: Array<{ name: string; path: string }>;
    buildBranch: string;
    buildCommit: string;
  };
  agentHub: {
    mode: string;
    address: string;
    port: string;
    endpoint: string;
    connected: boolean;
    compatible: boolean;
    version: string;
    paths: { config: string; sessions: string; archive: string; logs: string };
    error: string;
  };
}

export interface SettingsDraft {
  tab: "system" | "workspace" | "agenthub" | "profiles" | "notifications";
  workspacePath: string;
  createWorkspace: boolean;
  workspaceLanguage: "en" | "zh-CN";
  initialUserName: string;
  endpoint: string;
  profiles: ProfileDraft[];
  agentProviders: AgentHubConfigProvider[];
  agentConfigs: AgentHubConfigAgent[];
  dirty: boolean;
}

export interface SettingsModel {
  open: boolean;
  identity: string;
  dataVersion: number;
  initialTab: SettingsDraft["tab"];
  workspaces: WorkspaceOption[];
  activeWorkspaceId: string;
  workspaceUserNames?: Record<string, string>;
  workspaceIcons: Array<{ id: string; label: string; src: string }>;
  workspaceIconSavingId: string;
  suggestedUserName: string;
  system: SystemInfo | null;
  agentHub: AgentHubSettings;
  profiles: ProfileDraft[];
  agents: AgentOption[];
  notifications: NotificationPreferences;
  onClose: (dirty: boolean) => void;
  onAddWorkspace: (draft: SettingsDraft) => Promise<void>;
  onRemoveWorkspace: (id: string, draft: SettingsDraft) => Promise<void>;
  onWorkspaceIcon: (id: string, icon: string, draft: SettingsDraft) => Promise<void>;
  onSaveWorkspaceName: (id: string, name: string, draft: SettingsDraft) => Promise<void>;
  onSaveAgentHub: (draft: SettingsDraft) => Promise<void>;
  onSetProviderCommand: (providerId: string, command: string) => Promise<AgentHubConfigProvider>;
  onBrowserNotifications: (enabled: boolean) => void;
  onCompletionSound: (enabled: boolean) => void;
  onToast: (message: string) => void;
}
