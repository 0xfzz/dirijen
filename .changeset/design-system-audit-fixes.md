---
"@dirijen/web": patch
"@dirijen/web-sdk": minor
---

Design-system audit fixes. Controls share one height scale and resting border, mobile dialog and approval buttons are 44px, and user-message footers no longer overlap the next message or wrap under short bubbles. UI primitives gain size, surface, and variant props (`Input` adornments, `SearchInput` surfaces, `Button` `nav` and `responsiveTouch`, `Sheet` widths, and more). `FactList` values are monospace unless `mono: false`, and `SettingsPaneTemplate` is flush unless `framed`.
