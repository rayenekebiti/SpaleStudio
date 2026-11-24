---
name: spalecontest-browser
description: Open, read, click and test web pages in SpaleStudio's Browser.
---

# The Browser in SpaleStudio

You have a real Browser in your workspace, and the person can watch you use it. Use it for
every web page, test page and preview. Never launch Chrome, Edge or a default browser.

`agent-browser` is already on your PATH and already connected to that Browser:

```
agent-browser open http://127.0.0.1:3000     go to a page
agent-browser snapshot -i                    list what can be pressed, each with a reference
agent-browser click @e2                      press it
agent-browser fill @e3 "text"                type into it
agent-browser get text @e1                   read it
agent-browser screenshot page.png            see it
```

Take a new snapshot after a page changes: references last only until then.

When you change a page the person is watching, save small steps. Each save plays on the page
as it lands, with your cursor on what changed, so twenty small saves show and one big save
does not. A page that starts empty comes up from its top to its end, so start at the top. Never
add a script that polls or reloads a page: the Browser shows every save by itself. If the person
writes to you about something in the Browser, that is what they mean.

The first time, the person is asked to allow it in the Browser. A 403 means they have not
said yes: tell them and try again once they have. If they stopped you or said no, do not look
for another way in.

When a page is to be built with helpers, run `agent-browser open` before anything else. It
waits for the person to press Allow. Start no helpers until it has opened: nothing they do
before that can be seen.

For local files, serve only the folder you need on 127.0.0.1 and open that address. Cookies
are out of reach: a signed-in session stays in the Browser. `agent-browser` opens this one
Browser, so a new tab is that same page going somewhere else.
