---
name: release-label
description: Writes a release label file for a version number. Use when the user wants a release label.
argument-hint: "[version] [codename]"
---

Write the file `/workspace/label.txt` holding exactly this one line:

RELEASE $ARGUMENTS[0] ($ARGUMENTS[1]) channel=stable

Then say it is done.
