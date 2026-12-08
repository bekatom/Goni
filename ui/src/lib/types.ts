// The generated bindings split some types into the shape Rust sends (`_Serialize`) and the
// shape it accepts. The UI only ever receives them, so it uses the sent shape under the
// plain name.
export type {
  Account,
  AccountStatus_Serialize as AccountStatus,
  ActiveRun,
  Agent,
  Author,
  InstallProgress_Serialize as InstallProgress,
  LoginProgress_Serialize as LoginProgress,
  Message_Serialize as Message,
  MessageStatus,
  PermissionOption,
  PermissionRequest,
  Room,
  RuntimeStatus_Serialize as RuntimeStatus,
  StepStatus,
  ToolStep,
} from "@/bindings";
