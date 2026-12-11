# Preflight gaps: eusc-de-east-1

Inputs `cdk` (CDK app, synthesized with `AWS_REGION=eusc-de-east-1` and the default `config-templates`) · esc-preflight 0.4.0 · 2026-12-11 · mode static (no `--profile`; types, properties, quotas and SCPs were not checked against a target account)

## Decisions needed

### 1. availability · PF-ecd9b5c9
- Resource: `DataspaceConnectorPipelineStack/ConfigRepoA0A331A1` (`DataspaceConnectorPipelineStack/ConfigRepo`) in `cdk`, `cdk/lib/pipeline-stack.ts` (`new Repository(this, "ConfigRepo", …)`) · `AWS::CodeCommit::Repository`
- Finding: `Not available in the target region (AWS::CodeCommit::Repository)`
- Decision needed: `Not available in the target region. Remove the resource from the deployment there or replace it with a service the region offers.`
- Known mitigations: none in the report. The app already supports `configSource: s3` in `pipeline.yaml` (see `README.md`, `configSource`), which reads the config from a versioned bucket the pipeline stack creates instead of a CodeCommit repository; `configSource: github` needs CodeConnections, which the owner must confirm in the target.
- Before deciding, the owner needs: whether deployments in the target set `configSource: s3` (the default `codecommit` creates this repository), and whether any existing config history in CodeCommit must be kept elsewhere.
- Decision: left for the owner

## Proposals applied

None.

## Verify

- `cdk/lib/constructs/edc-api.ts`: the API Gateway invoke resource policy literal `arn:aws:execute-api:*` was not in the report (the default config sets no invoke principals, so the policy is not synthesized). It was changed to `` `arn:${Aws.PARTITION}:execute-api:*` ``, the same replacement the report gives for the other ARN literals. Confirm with a synth of a config that sets API principals.

## Not in the report

- The CodeBuild synth step clones `https://github.com/<appRepo>.git` (`cdk/lib/pipeline-stack.ts`); the owner should confirm outbound access to GitHub from CodeBuild in the target.

## Not checked

- Custom resource handler code (`cdk/lib/portal-connector`, `cdk/lib/dtr-offer`, the inline `EdcTokenKeyPair` handler).
- Connector configs other than the default `config-templates`.
