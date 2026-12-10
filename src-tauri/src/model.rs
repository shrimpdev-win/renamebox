use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type Id = String;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictPolicy {
    AutoResolve,
    Block,
    SkipErrors,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UndoScope {
    All,
    Eligible,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    System,
    Ko,
    En,
    Ja,
    Zh,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ThemeMode {
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Storage {
    Ntfs,
    Exfat,
    Fat32,
    Smb,
    OneDrive,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub id: Id,
    pub parent_id: Option<Id>,
    pub display_path: String,
    pub storage: Storage,
    pub file_count: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Prefix,
    Suffix,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExifState {
    Pending,
    Found,
    Missing,
    Unreadable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileItem {
    pub id: Id,
    pub name: String,
    pub folder_ids: Vec<Id>,
    pub storage: Storage,
    pub display_parent: String,
    pub size_bytes: String,
    pub modified_at_ms: Option<i64>,
    pub created_at_ms: Option<i64>,
    pub exif_date: Option<String>,
    pub exif_state: ExifState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DateSource {
    Today,
    Modified,
    Created,
    Exif,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SequencePosition {
    Prefix,
    Suffix,
    Replace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplaceMatch {
    First,
    All,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InsertPosition {
    Front,
    Back,
    Index,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LetterCaseStyle {
    Lower,
    Upper,
    Title,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExtensionAction {
    Lower,
    Upper,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RenameRule {
    Date {
        id: Id,
        enabled: bool,
        source: DateSource,
        format: String,
        side: Side,
        separator: String,
    },
    FixedDate {
        id: Id,
        enabled: bool,
        date: String,
        confirm_on_preset_load: bool,
        format: String,
        side: Side,
        separator: String,
    },
    TrimEnd {
        id: Id,
        enabled: bool,
        count: u32,
    },
    ReplaceAllName {
        id: Id,
        enabled: bool,
        text: String,
    },
    NormalizeNfc {
        id: Id,
        enabled: bool,
    },
    Sequence {
        id: Id,
        enabled: bool,
        start: u32,
        step: u32,
        width: u32,
        position: SequencePosition,
        separator: String,
    },
    Replace {
        id: Id,
        enabled: bool,
        find: String,
        replacement: String,
        regex: bool,
        case_sensitive: bool,
        #[serde(rename = "match")]
        match_mode: ReplaceMatch,
    },
    Insert {
        id: Id,
        enabled: bool,
        position: InsertPosition,
        index: u32,
        text: String,
    },
    Remove {
        id: Id,
        enabled: bool,
        index: u32,
        count: u32,
    },
    RemoveParentheses {
        id: Id,
        enabled: bool,
    },
    Whitespace {
        id: Id,
        enabled: bool,
        replacement: String,
        trim_edges: bool,
    },
    MapChars {
        id: Id,
        enabled: bool,
        characters: String,
        replacement: String,
    },
    LetterCase {
        id: Id,
        enabled: bool,
        style: LetterCaseStyle,
    },
    Extension {
        id: Id,
        enabled: bool,
        action: ExtensionAction,
    },
    ExtensionSet {
        id: Id,
        enabled: bool,
        value: String,
    },
}

impl RenameRule {
    pub fn id(&self) -> &str {
        match self {
            Self::Date { id, .. }
            | Self::FixedDate { id, .. }
            | Self::TrimEnd { id, .. }
            | Self::ReplaceAllName { id, .. }
            | Self::NormalizeNfc { id, .. }
            | Self::Sequence { id, .. }
            | Self::Replace { id, .. }
            | Self::Insert { id, .. }
            | Self::Remove { id, .. }
            | Self::RemoveParentheses { id, .. }
            | Self::Whitespace { id, .. }
            | Self::MapChars { id, .. }
            | Self::LetterCase { id, .. }
            | Self::Extension { id, .. }
            | Self::ExtensionSet { id, .. } => id,
        }
    }

    pub fn enabled(&self) -> bool {
        match self {
            Self::Date { enabled, .. }
            | Self::FixedDate { enabled, .. }
            | Self::TrimEnd { enabled, .. }
            | Self::ReplaceAllName { enabled, .. }
            | Self::NormalizeNfc { enabled, .. }
            | Self::Sequence { enabled, .. }
            | Self::Replace { enabled, .. }
            | Self::Insert { enabled, .. }
            | Self::Remove { enabled, .. }
            | Self::RemoveParentheses { enabled, .. }
            | Self::Whitespace { enabled, .. }
            | Self::MapChars { enabled, .. }
            | Self::LetterCase { enabled, .. }
            | Self::Extension { enabled, .. }
            | Self::ExtensionSet { enabled, .. } => *enabled,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictKind {
    EmptyName,
    InvalidCharacter,
    ReservedName,
    TrailingDotOrSpace,
    ComponentTooLong,
    PathTooLong,
    DuplicateTarget,
    TargetOccupied,
    SourceMissing,
    SourceChanged,
    Locked,
    AccessDenied,
    UnsupportedEntry,
    UnavailableMetadata,
    RuleLimit,
    LaterBatch,
    Io,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WarningKind {
    LegacyPathLength,
    ExtensionChange,
    ExifFallback,
    ModifiedContent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutoResolveReason {
    EmptyName,
    InvalidCharacter,
    ReservedName,
    TrailingDotOrSpace,
    ComponentTooLong,
    DuplicateTarget,
    TargetOccupied,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoResolveDetail {
    pub reason: AutoResolveReason,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TraceKind {
    Rule,
    AutoResolve,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceStep {
    pub rule_id: Option<Id>,
    pub kind: TraceKind,
    pub enabled: bool,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSegment {
    pub before_start: u32,
    pub before_end: u32,
    pub after_start: u32,
    pub after_end: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvalidRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PreviewStatus {
    Pending,
    Unchanged,
    Changed,
    Blocked,
    Skipped,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRow {
    pub file_id: Id,
    pub before: String,
    pub after: Option<String>,
    pub status: PreviewStatus,
    pub auto_resolved: Vec<AutoResolveDetail>,
    pub diff: Vec<DiffSegment>,
    pub conflicts: Vec<ConflictKind>,
    pub invalid_ranges: Vec<InvalidRange>,
    pub warnings: Vec<WarningKind>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanTotals {
    pub pending: u32,
    pub unchanged: u32,
    pub changed: u32,
    pub blocked: u32,
    pub skipped: u32,
    pub auto_resolved: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameBatchPlan {
    pub plan_id: Id,
    pub session_id: Id,
    pub revision: u32,
    pub request_id: Id,
    pub conflict_policy: ConflictPolicy,
    pub selection_revision: u32,
    pub ready: bool,
    pub totals: PlanTotals,
    pub warnings: BTreeMap<WarningKind, u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    Succeeded,
    Partial,
    RolledBack,
    RecoveryRequired,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionResult {
    pub operation_id: Id,
    pub batch_id: Id,
    pub outcome: Outcome,
    pub applied: u32,
    pub unchanged: u32,
    pub skipped: u32,
    pub unresolved: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BatchState {
    InProgress,
    Completed,
    Partial,
    Undone,
    RecoveryRequired,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoBatchRecord {
    pub batch_id: Id,
    pub display_parents: Vec<String>,
    pub rules_snapshot: Vec<RenameRule>,
    pub started_at_ms: i64,
    pub completed_at_ms: Option<i64>,
    pub state: BatchState,
    pub applied: u32,
    pub undone: u32,
    pub remaining: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "camelCase")]
pub enum SortOrder {
    Name { direction: SortDirection },
    Modified { direction: SortDirection },
    Size { direction: SortDirection },
    Manual,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub id: Id,
    pub name: String,
    pub built_in: bool,
    pub sort: SortOrder,
    pub rules: Vec<RenameRule>,
}

fn default_schema_version() -> u32 {
    1
}
fn default_theme_mode() -> ThemeMode {
    ThemeMode::System
}
fn default_language() -> Language {
    Language::System
}
fn default_conflict_policy() -> ConflictPolicy {
    ConflictPolicy::AutoResolve
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_theme_mode")]
    pub theme: ThemeMode,
    #[serde(default = "default_language")]
    pub language: Language,
    #[serde(default)]
    pub include_subfolders: bool,
    #[serde(default = "default_conflict_policy")]
    pub conflict_policy: ConflictPolicy,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            schema_version: 1,
            theme: ThemeMode::System,
            language: Language::System,
            include_subfolders: false,
            conflict_policy: ConflictPolicy::AutoResolve,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanNoticeReason {
    Depth,
    Limit,
    Reparse,
    Unreadable,
    Unsupported,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanNotice {
    pub display_path: String,
    pub reason: ScanNoticeReason,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub revision: u32,
    pub count: u32,
    pub truncated: bool,
    pub roots_truncated: Vec<Id>,
    pub notices: Vec<ScanNotice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProgressPhase {
    Checking,
    Staging,
    Publishing,
    RollingBack,
    Recovering,
    Finished,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub operation_id: Id,
    pub seq: u32,
    pub phase: ProgressPhase,
    pub completed: u32,
    pub total: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum UndoState {
    Eligible,
    Held,
    Undone,
    Ineligible,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryStatus {
    Applied,
    Unchanged,
    Skipped,
    Unresolved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryReason {
    EmptyName,
    InvalidCharacter,
    ReservedName,
    TrailingDotOrSpace,
    ComponentTooLong,
    PathTooLong,
    DuplicateTarget,
    TargetOccupied,
    SourceMissing,
    SourceChanged,
    Locked,
    AccessDenied,
    UnsupportedEntry,
    UnavailableMetadata,
    RuleLimit,
    LaterBatch,
    Io,
    Dependency,
    Cancelled,
    Rollback,
}

impl From<ConflictKind> for EntryReason {
    fn from(value: ConflictKind) -> Self {
        match value {
            ConflictKind::EmptyName => Self::EmptyName,
            ConflictKind::InvalidCharacter => Self::InvalidCharacter,
            ConflictKind::ReservedName => Self::ReservedName,
            ConflictKind::TrailingDotOrSpace => Self::TrailingDotOrSpace,
            ConflictKind::ComponentTooLong => Self::ComponentTooLong,
            ConflictKind::PathTooLong => Self::PathTooLong,
            ConflictKind::DuplicateTarget => Self::DuplicateTarget,
            ConflictKind::TargetOccupied => Self::TargetOccupied,
            ConflictKind::SourceMissing => Self::SourceMissing,
            ConflictKind::SourceChanged => Self::SourceChanged,
            ConflictKind::Locked => Self::Locked,
            ConflictKind::AccessDenied => Self::AccessDenied,
            ConflictKind::UnsupportedEntry => Self::UnsupportedEntry,
            ConflictKind::UnavailableMetadata => Self::UnavailableMetadata,
            ConflictKind::RuleLimit => Self::RuleLimit,
            ConflictKind::LaterBatch => Self::LaterBatch,
            ConflictKind::Io => Self::Io,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryResult {
    pub entry_id: Id,
    pub file_id: Option<Id>,
    pub undo_state: UndoState,
    pub warnings: Vec<WarningKind>,
    pub auto_resolved: Vec<AutoResolveDetail>,
    pub before: String,
    pub after: Option<String>,
    pub display_parent: String,
    pub status: EntryStatus,
    pub reason: Option<EntryReason>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    InvalidInput,
    Forbidden,
    Busy,
    StalePlan,
    Conflict,
    InvalidRule,
    InvalidCapture,
    JournalUnavailable,
    RecoveryRequired,
    NotFound,
    Io,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrorCode,
    pub params: BTreeMap<String, serde_json::Value>,
    pub file_id: Option<Id>,
    pub rule_id: Option<Id>,
    pub os_code: Option<i32>,
}

impl AppError {
    pub fn simple(code: ErrorCode) -> Self {
        Self {
            code,
            params: BTreeMap::new(),
            file_id: None,
            rule_id: None,
            os_code: None,
        }
    }

    pub fn with_param(mut self, key: impl Into<String>, value: impl Into<serde_json::Value>) -> Self {
        self.params.insert(key.into(), value.into());
        self
    }

    pub fn with_rule(mut self, rule_id: impl Into<String>) -> Self {
        self.rule_id = Some(rule_id.into());
        self
    }

    pub fn with_file(mut self, file_id: impl Into<String>) -> Self {
        self.file_id = Some(file_id.into());
        self
    }

    pub fn with_os_code(mut self, code: Option<i32>) -> Self {
        self.os_code = code;
        self
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionKind {
    Files,
    Sample,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PickKind {
    Files,
    Folder,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionOpenResult {
    pub session_id: Id,
    pub revision: u32,
    pub recovery_ids: Vec<Id>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionSyncResult {
    pub selection_revision: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewRowsPage {
    pub count: u32,
    pub rows: Vec<PreviewRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRowsPage {
    pub count: u32,
    pub rows: Vec<EntryResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoInspection {
    pub check_id: Id,
    pub eligible: u32,
    pub held: u32,
    pub warnings: Vec<WarningKind>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationStatus {
    pub progress: Progress,
    pub result: Option<ExecutionResult>,
}
