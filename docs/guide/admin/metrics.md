---
title: Monitoring with Prometheus
summary: What Kaiju's Prometheus metrics cover (runs, tool calls, approvals, models and tokens, sandboxes, proxies, background jobs, page speed in members' browsers, where the time of sending a message goes), what they never contain, and who sets up scraping and the starter Grafana dashboard.
section: Site admin
order: 3
audience: admin
---

Kaiju publishes operational metrics for Prometheus, so whoever runs your cluster can graph and
alert on it next to everything else. There is nothing to turn on in the Site console: scraping is a
deployment setting, chosen by whoever installed Kaiju.

## What the metrics show

- **Runs**: started and finished, by outcome, and how long they took.
- **Tool calls**: how many the server allowed, denied or asked a member about.
- **Approvals**: asked, answered and expired, how long people took to answer, and how many are
  waiting right now.
- **Models**: calls, errors and tokens in and out per model in your catalog, and latency.
- **Sandboxes**: wakes and how long they took, hibernations, and how many are awake.
- **Page speed in members' browsers**: how long pages take to show their content (LCP), to
  answer a click or key press (INP), and how much they jump while loading (CLS), per page of the
  app, as members' own browsers measured them.
- **Sending a message**: how long each step of sending takes (sign-in check, limits, permissions
  and budget, saving the message, starting the agent), to see where a slow send spends its time.
- **Platform health**: request rates and latency, team namespace reconcile failures, database
  connections, background jobs (retention, the audit address sweep, schedules, memory jobs),
  internet access allowed and blocked by the egress proxy, and connector calls.
- **Build**: which version of each part of Kaiju is running.

The numbers are site-wide. They never contain a person, a conversation, a prompt, a file, an email
address or anything a member or an agent wrote. Page speed names only the kind of page
(for example "a conversation" or "an agent's page"), never which one. Workspaces appear only as an opaque id, and only
when the installation turns that on for run and token counts.

## Who can read them

Only the Prometheus your installer names. The metrics port is separate from the address people use,
is never reachable through the web address, and agents' sandboxes can never reach it. A token can
be required on top.

## Setting it up

Ask whoever installed Kaiju. The installation guide (`docs/install.md`, section "Metrics
(Prometheus)") and `docs/metrics.md` describe the settings, the full list of metrics, a starter
Grafana dashboard and how to scrape the model gateway's own provider metrics.

## Prometheus and System health

The Site console's [System health](system-health.md) page can also read a Prometheus for node
disk use, workspace volume use, node clocks and scrape targets. Without one those rows say **Not
configured**. It is the same kind of deployment setting (`systemHealth.prometheus.url`, install
guide section "System health"), and Kaiju sends that Prometheus only fixed queries.
