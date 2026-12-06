# IMP-19: Handover

- Changing the template: edit `packages/invoice-templates`, bump `TEMPLATE_VERSION`, and
  update the expected hash in its test (the test fails otherwise).
- A storage bucket adapter implements `ObjectStore` (`putOnce`, `get`, `head`); keep it
  write-once.
