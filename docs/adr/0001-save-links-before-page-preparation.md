# Save links before preparing their pages

A person can save a valid submitted URL even when the target site is slow or unavailable. We persist the link first and prepare the page asynchronously, retaining the submitted URL and showing preparation state. This accepts delayed or failed page details in exchange for keeping saving independent of a third-party site's availability; subsequent processing still needs recovery and safe URL handling.
