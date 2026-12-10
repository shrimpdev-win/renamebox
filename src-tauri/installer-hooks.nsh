; RenameBox NSIS installer copy, visual alignment, and metadata (UTF-8 with BOM).
!define MUI_HEADERIMAGE_RIGHT

LangString RenameBoxTitle 1042 "리네임박스 (RenameBox) 설치"
LangString RenameBoxTitle 1033 "Install RenameBox"
LangString RenameBoxTitle 2052 "安装 RenameBox 批量重命名工具"
LangString RenameBoxTitle 1041 "リネームボックス (RenameBox) のインストール"

LangString RenameBoxDescription 1042 "변경 전/후 실시간 미리보기와 원클릭 되돌리기를 지원하는 쉬운 파일 이름 일괄 변경기 리네임박스입니다."
LangString RenameBoxDescription 1033 "Fast and safe bulk file renamer with real-time preview, auto conflict resolution, and one-click undo."
LangString RenameBoxDescription 2052 "支持实时前后预览、自动解决冲突与一键撤销的轻量级批量文件重命名工具。"
LangString RenameBoxDescription 1041 "リアルタイム変更前後プレビュー、競合自動解決、ワンクリック元に戻す対応の一括ファイル名変更アプリです。"

LangString RenameBoxWelcome 1042 "사진·문서·영상·디자인 파일 이름을 한 번에 깔끔하게 정리하는 Windows 데스크톱 유틸리티, 리네임박스입니다.$\r$\n$\r$\n• 변경 전/후 실시간 Diff 미리보기 및 자동 충돌 해결$\r$\n• 폴더·하위 폴더 추가 및 원클릭 되돌리기(Undo)$\r$\n• 한국어 · English · 日本語 · 简体中文 4개 언어 기본 지원$\r$\n$\r$\n'다음'을 눌러 리네임박스 설치를 시작하세요."
LangString RenameBoxWelcome 1033 "Organize photos, documents, videos, and design assets cleanly in seconds with RenameBox.$\r$\n$\r$\n• Real-time before/after diff preview & automatic conflict resolution$\r$\n• Folder / subfolder batch rename with persistent one-click Undo$\r$\n• Built-in Korean, English, Japanese, and Simplified Chinese UI$\r$\n$\r$\nClick Next to install RenameBox."
LangString RenameBoxWelcome 2052 "使用 RenameBox 轻松批量整理照片、文档、视频与设计文件的 Windows 桌面工具。$\r$\n$\r$\n• 实时更改前后差异预览与自动冲突解决$\r$\n• 支持添加文件夹/子文件夹及持久化一键撤销 (Undo)$\r$\n• 内置简体中文、韩语、英语、日语四种界面语言$\r$\n$\r$\n点击“下一步”开始安装 RenameBox。"
LangString RenameBoxWelcome 1041 "写真・文書・動画・デザインファイルの名前を一括で美しく整理する Windows デスクトップツール、リネームボックスです。$\r$\n$\r$\n• リアルタイム変更前後差分プレビュー＆競合の自動解決$\r$\n• フォルダー／サブフォルダー対応＆ワンクリック元に戻す (Undo)$\r$\n• 日本語・韓国語・英語・簡体字中国語の4言語に対応$\r$\n$\r$\n「次へ」をクリックして RenameBox をインストールします。"

!define MUI_WELCOMEPAGE_TITLE "$(RenameBoxTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(RenameBoxWelcome)"

VIAddVersionKey "CompanyName" "RenameBox"
VIAddVersionKey "Comments" "RenameBox - Fast and safe bulk file renamer with real-time before/after preview, auto conflict resolution, and one-click undo."

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "Comments" "$(RenameBoxDescription)"
!macroend
