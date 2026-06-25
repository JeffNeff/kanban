// Filesystem locations Kanban uses to host an embedded code-server instance.
// Everything lives under ~/.cline/kanban/code-server so it is isolated from the
// user's own VS Code / code-server install and from Kanban's other state.
import { homedir } from "node:os";
import { join } from "node:path";

export const CODE_SERVER_HOME = join(homedir(), ".cline", "kanban", "code-server");
// Downloaded standalone releases, one subdirectory per pinned version.
export const CODE_SERVER_RELEASES_DIR = join(CODE_SERVER_HOME, "releases");
// Dedicated user-data / extensions dirs so the embedded instance never touches
// the user's own code-server profile.
export const CODE_SERVER_DATA_DIR = join(CODE_SERVER_HOME, "user-data");
export const CODE_SERVER_EXTENSIONS_DIR = join(CODE_SERVER_HOME, "extensions");
// Generated multi-root workspace listing every open Kanban project.
export const CODE_SERVER_WORKSPACE_FILE = join(CODE_SERVER_HOME, "kanban.code-workspace");
// Settings file for the embedded editor (enable flag, binary override, version).
export const CODE_SERVER_CONFIG_FILE = join(CODE_SERVER_HOME, "config.json");
