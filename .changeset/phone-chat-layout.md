---
'@dirijen/web': minor
'@dirijen/web-sdk': minor
---

Phones get an app-style layout: a back arrow to the session list, a shorter header with a single ⋯
menu that holds the side panel, and a composer laid out like the desktop one. The model sheet is a
short menu that opens one page per setting, Details is one list of one-line rows, and past
conversations resume from their own sheet with the search held on top. New chat setup and its
folder browser use the same menu, with their actions held at the bottom. Dropdown menus open on a
completed tap, so a finger no longer picks the item that appears beneath it.
Tool cards drop repeated headings: a command and what it printed share one box, and a file edit shows
just the code. The phone session list, Settings menu and New chat title field are plainer.
On phones the split-view bar gives the chat name the full width, with the page dots under it.
`Sheet` gains a `tall` size, `CopyButton` an `iconOnly` form, and one-line `OptionListItem` rows are centred.
Split view on phones and tablets now shows two chats per page (three chats make two pages):
stacked on a phone, side by side where there is room. Turning a phone sideways no longer counts
as the keyboard opening.
The conversation column now grows with the window (800–960px, up from a fixed 700px).
