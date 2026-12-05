# Swarm channel motion verification

The sub-agent spark and the runs of light rest at opacity zero, so a stopped animation leaves nothing on the board. styles/motion.css disables CSS animation in low-CPU mode, and captions rest at opacity zero for the same reason. Finished signals are removed by a bounded timer.

SVG signals start on insertion, because begin=0 belongs to the board's timeline and would skip a late message. They return to an invisible state when they end and keep no endpoint transform.

Run `node scripts/check-swarm-motion-browser.cjs <artifact-directory>`. It covers late broadcasts, visible movement, direct mail and its caption, repeated arrivals at zoom 0.65 and 1.2, sub-agent signals, opacity after completion, low-CPU mode and reduced motion. Real SwarmView, SwarmBoard, CSS and SVG run in Chromium; native IO, the controller, terminal panels and stores are fixtures.
