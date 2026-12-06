---
title: Appearance
summary: How to switch between light and dark, and how your organization's name, logo and style preset are set.
section: Appearance
order: 1
audience: member
---

Kaiju has a light and a dark theme, and your organization can give it its own name, logo and style.
You choose light or dark for yourself; the rest is set once for the whole site by a site admin.

## Light or dark

Until you choose, Kaiju follows your device's setting: light when your system is light, dark when it
is dark. To choose yourself, press **Dark theme** (the sun or moon button) in the top bar; it is
also in the command palette (Ctrl+K or Cmd+K). The admin consoles have the same button.

Your choice is kept in this browser only. Another browser or device starts by following its own
system setting again.

## Your organization's look

Site admins set the look for everyone, in the site console's **Appearance** page (under
**System**):

- **Site name** (shown in the bar, the browser tab and sign-in, and in the subject and text of
  every email the site sends, such as invitations, password resets and notices), with the option
  to **Show the name next to the logo**. Left unset, it is "Kaiju";
- **Logo**, **Dark logo** and **Favicon**; a logo can **take the theme colour**;
- **Style**: one of the presets **Default**, **Slate**, **Forest**, **Plum**, **Ember**, **Tokyo
  Nights** and **Catalyst**, or **Custom** (an accent colour, **Corners** and a **Typeface**).

Every style has a light and a dark version, and Kaiju refuses colours that would make text too hard
to read. In **Default** (and **Custom**), the light theme has a light grey page behind white panels,
menus and the message box, and icons on buttons, in menus and in the file lists are blue, the
colour of links; hovering or opening one turns its icon to the text colour. **Catalyst** has blue
icons too; the other presets keep their icons in the text colour. Icons always keep a contrast of
at least 3:1, and coloured status icons (red, amber, green) keep their own colours. Changes reach everyone within about 30 seconds. There are no per-team or per-member styles.

## A one-colour logo in both themes

A logo drawn in one colour on a transparent background, say black, disappears on the dark theme's
dark bar (and a white one on the light bar). To make it work in both themes:

1. Save the logo as an **SVG** (in Inkscape, choose **Plain SVG**). A PNG, JPEG or WebP logo is
   always shown exactly as uploaded.
2. Upload it as the **Logo** in **Appearance**. When Kaiju sees that the logo uses only one colour
   and has no background of its own, it suggests **Logo takes the theme colour**: press **Turn on
   Logo takes the theme colour**. If you leave it off and the logo's colour is hard to see on the
   light or the dark bar, Appearance warns you.
3. With the switch on, Kaiju draws the logo in the theme's text colour: dark on the light bar,
   light on the dark bar. It changes colour as soon as anyone switches theme. The SVG favicon
   follows light and dark browser tabs in the same way. A **Dark logo** is then not needed (it is
   kept, not deleted).
4. Optional: give the logo its own colour in each theme under **Logo colour, light theme** and
   **Logo colour, dark theme** (a colour such as `#1b1b1f`; leave it empty for the theme's text
   colour), then **Save**. Kaiju refuses a colour that would not stand out from that theme's bar
   (it needs a contrast of at least 3:1). The favicon uses the same colours.

The **Preview** shows the logo on the light and the dark bar side by side before you save; a
change to the switch itself shows there once saved.

## Accessibility

- Kaiju follows your system's reduced-motion setting: glows and animations stay still.
- Every action has a text label for screen readers, and most have a keyboard shortcut. See
  [Keyboard shortcuts](reference/keyboard-shortcuts.md).
- Browser zoom works throughout; on narrow windows the layout switches to the phone layout. See
  [The Kaiju screen](getting-started/layout.md).

## Related

- [Site admin overview](admin/site-admin.md)
