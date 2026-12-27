# Temporary sessions

Requires DeepSeek Harness 0.4.0-rc.1 or another 0.4.x release.

Adds a **Temp** action beside **New Session** in the sidebar. The action does not open a directory picker.

The first click creates one fixed workspace named **临时会话** at `<Documents>/deepseek-harness/temp`. Every new temporary conversation in that workspace receives its own timestamped subdirectory as its working directory. The sidebar therefore shows one Temporary workspace with ordinary conversation rows, while file tools, the file panel, terminals, and the write boundary for each conversation use that conversation's own folder.

The action opens this workspace with the existing workspace navigation flow. An existing blank temporary conversation is reused instead of creating another blank conversation. The ordinary **New Session** action inside the Temporary workspace also gives each new conversation its own working folder.

Opening a temporary conversation from another Workspace also expands the Temporary group and its ancestors in the sidebar, and the opened temporary conversation remains selected. Groups that were already open before the action are left as they are.

A Fork or side conversation of a temporary conversation intentionally branches that conversation and inherits its source's working folder, matching how a normal DSH Fork inherits its source project. Forks do not receive an empty replacement folder.

## Configuration

The optional `baseDirectory` row setting changes the container folder. It must be an absolute path. The default is `<Documents>/deepseek-harness/temp`.

```yaml
- id: temp-session
  name: '@local/dsh-temp-session'
  config:
    baseDirectory: D:\Scratch\deepseek
```

## Boundaries

- Conversation logs remain in DSH's Session storage. The temporary folder holds files produced during the conversation.
- Folders are created when a new temporary conversation is created; the plugin does not remove old folders automatically.
- Renaming the Temporary workspace is allowed. The plugin finds it by its directory and keeps using it.
- The plugin requires Host access to create directories and uses the owner-authenticated local Web route `/temp-session/ensure`.
- Temporary conversations stay grouped by their original workspace. Changing their working directory does not create another sidebar workspace.
- If the plugin is disabled, existing workspaces and conversations remain usable, but new conversations no longer receive dedicated folders automatically.
