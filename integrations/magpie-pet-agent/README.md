# Magpie Pet Agent

Pet Agent lets Magpie supply the text models and routing groups that dsh-pet can select. Magpie owns provider credentials, model visibility and routing. Choose, save and test the model in Pet.

## Install and connect

1. In Magpie, open **Plugins** and add this folder as a local plugin. The folder contains `package.json` and `dsh-pet.agent.js`. The CLI equivalent is `magpie plugin add "<absolute path to this folder>"`.
2. Open **Agents** and find **Pet Agent**. Expand the remaining agents if the row is collapsed. Turn on the connection switch and use Magpie’s model visibility controls to choose what Pet can see.
3. Connect Pet to its local Agent. Open the model step in the first-use bubble or the model settings, then refresh the catalog. Choose a model or routing group, save it and run the model test.

Turn off the Pet Agent switch and confirm **Disconnect and restore**. Magpie restores the previous values in the handoff. The selected model stays in Pet’s settings and becomes unavailable if its source is withdrawn.

## Handoff

Magpie manages `~/.config/dsh-pet/magpie-agent.json`. Run Magpie and the Pet service with the same user home so both resolve the same file. The v1 handoff contains `version`, the HTTP loopback `/v1` `baseUrl`, the public loopback `clientId` `magpie-dsh-pet`, and `models` with `id` and `label`. Model and group IDs are kept verbatim. A connected catalog can be empty. Provider credentials stay with Magpie.

Plugin version `0.1.0` was tested on Windows with Magpie `0.1.4947`. See the [Windows verification and captured handoff](../../.trellis/tasks/archive/2026-11/11-27-magpie-pet-agent-plugin/progress.md).

Run the plugin checks from the repository root with `node --test integrations/magpie-pet-agent/dsh-pet.agent.test.js`.
