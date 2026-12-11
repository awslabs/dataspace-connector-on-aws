// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  Aws,
  Duration,
  Fn,
  RemovalPolicy,
  Stack,
  StackProps,
} from "aws-cdk-lib";
import { LinuxArmBuildImage, LinuxBuildImage } from "aws-cdk-lib/aws-codebuild";
import { Code, Repository } from "aws-cdk-lib/aws-codecommit";
import { PipelineType } from "aws-cdk-lib/aws-codepipeline";
import { S3Trigger } from "aws-cdk-lib/aws-codepipeline-actions";
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
} from "aws-cdk-lib/aws-s3";
import { BucketDeployment, Source } from "aws-cdk-lib/aws-s3-deployment";
import { Effect, PolicyStatement } from "aws-cdk-lib/aws-iam";

import { Construct } from "constructs";

import {
  CodeBuildStep,
  CodePipeline,
  CodePipelineSource,
  ManualApprovalStep,
} from "aws-cdk-lib/pipelines";

import { DeploymentStage } from "./deployment-stage";
import {
  basyxEntries,
  basyxStackName,
  DeploymentConfig,
  PersistenceType,
  PipelineYaml,
  persistenceTypesInUse,
  resolveDeploymentName,
} from "./config/config";
import { stackDescription } from "./deployment-metrics";

export interface PipelineStackProps extends StackProps {
  readonly pipelineConfig: PipelineYaml;
  readonly deploymentConfig: DeploymentConfig;
  /** Folder a new CodeCommit config repo is seeded from (only read at repository creation). */
  readonly seedPath: string;
}

/**
 * The Gradle tasks that build the runtime jars the connectors' images need:
 * shadowJar for DynamoDB, postgresShadowJar for PostgreSQL.
 */
export function runtimeJarTasks(
  persistence: ReadonlySet<PersistenceType>,
): string[] {
  return [
    ...(persistence.has("dynamodb") ? ["shadowJar"] : []),
    ...(persistence.has("postgres") ? ["postgresShadowJar"] : []),
  ];
}

export class PipelineStack extends Stack {
  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, {
      ...props,
      description: stackDescription("pipeline"),
    });

    const config = props.pipelineConfig;
    const deploymentName = resolveDeploymentName(config);

    const configSource =
      config.configSource === "github"
        ? CodePipelineSource.connection(config.configRepoName!, "main", {
            connectionArn: config.connectionArn!,
          })
        : config.configSource === "s3"
          ? this.s3ConfigSource(props.seedPath)
          : CodePipelineSource.codeCommit(
              new Repository(this, "ConfigRepo", {
                repositoryName: `${deploymentName}-config`,
                description:
                  "Configuration repository for Dataspace Connector on AWS deployments",
                code: Code.fromDirectory(props.seedPath, "main"),
              }),
              "main",
            );

    const jarTasks = runtimeJarTasks(
      persistenceTypesInUse(props.deploymentConfig),
    ).join(" ");

    const synth = new CodeBuildStep("Synth", {
      input: configSource,
      buildEnvironment: { buildImage: LinuxBuildImage.STANDARD_7_0 },
      installCommands: ["n 24"],
      commands: [
        // A copy of the config as checked out, before the app clone lands next to it: the
        // seed of a config bucket, so self-mutation keeps the object key deploy.sh wrote.
        `SEED_PATH=$(mktemp -d)/config && cp -R . "$SEED_PATH"`,
        `APP_VERSION=$(python3 -c "import yaml; print(yaml.safe_load(open('pipeline.yaml'))['appVersion'])")`,
        `echo "Using app version: $APP_VERSION"`,
        `git clone https://github.com/${config.appRepo}.git app`,
        `cd app && git checkout "$APP_VERSION"`,
        `cd edc && ./gradlew clean ${jarTasks}`,
        `cd ../cdk && npm ci --ignore-scripts && npx tsc`,
        `npx cdk synth --app 'node dist/app.js' --context config-path=../.. --context seed-path="$SEED_PATH" --context deployment-name=${deploymentName}`,
      ],
      primaryOutputDirectory: "app/cdk/build/cdk.out",
    });

    const pipeline = new CodePipeline(this, "Pipeline", {
      pipelineName: `${deploymentName}Pipeline`,
      pipelineType: PipelineType.V2,
      synth,
      selfMutation: true,
      dockerEnabledForSelfMutation: true,
      assetPublishingCodeBuildDefaults: {
        buildEnvironment: {
          buildImage: LinuxArmBuildImage.AMAZON_LINUX_2023_STANDARD_3_0,
          privileged: true,
        },
      },
    });

    const stage = pipeline.addStage(
      new DeploymentStage(this, deploymentName, {
        config: props.deploymentConfig,
        deploymentName,
      }),
    );

    const cleanUp = this.cleanUpStacksStep(
      deploymentName,
      props.deploymentConfig,
    );
    if (config.requireApproval) {
      const approve = new ManualApprovalStep("Approve");
      cleanUp.addStepDependency(approve);
      stage.addPre(approve);
    }
    stage.addPre(cleanUp);
  }

  /**
   * The config as a zip in a versioned bucket, for partitions without
   * CodeCommit or CodeConnections. The stack writes the zip from the config it
   * deploys, so a config change is a deploy.sh run, which then starts the
   * pipeline; the source does not poll.
   */
  private s3ConfigSource(seedPath: string): CodePipelineSource {
    const bucket = new Bucket(this, "ConfigBucket", {
      versioned: true,
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    const config = new BucketDeployment(this, "Config", {
      sources: [Source.asset(seedPath)],
      destinationBucket: bucket,
      extract: false,
      prune: false,
    });
    return CodePipelineSource.s3(bucket, Fn.select(0, config.objectKeys), {
      actionName: "Config",
      trigger: S3Trigger.NONE,
    });
  }

  private stackArn(stackName: string): string {
    return `arn:${Aws.PARTITION}:cloudformation:${this.region}:${this.account}:stack/${stackName}/*`;
  }

  /**
   * Before the deploy, deletes the BaSyx and connector stacks whose config is
   * gone, BaSyx first, and any left in ROLLBACK_COMPLETE by a failed first
   * create, which accept no change set. That includes SharedInfra, checked
   * last because the others depend on it. CDK Pipelines never deletes a stack
   * itself. A connector stack's delete removes its portal registration, a
   * BaSyx stack's delete its DTR offer. The stacks of one group are deleted in
   * parallel, because a stack with an Aurora cluster takes about 20 minutes.
   */
  private cleanUpStacksStep(
    deploymentName: string,
    config: DeploymentConfig,
  ): CodeBuildStep {
    const connectors = `${deploymentName}-Connector-`;
    const basyx = basyxStackName(deploymentName, "");
    const sharedInfra = `${deploymentName}-SharedInfra`;
    const keep = [
      sharedInfra,
      ...config.connectors.map((c) => `${connectors}${c.connectorId}`),
      ...basyxEntries(config).map((b) =>
        basyxStackName(deploymentName, b.bpnl),
      ),
    ];
    return new CodeBuildStep("CleanUpStacks", {
      // Deleting a stack with an Aurora cluster takes about 20 minutes, and the
      // BaSyx and connector groups run one after the other.
      timeout: Duration.hours(2),
      commands: [
        `KEEP=" ${keep.join(" ")} "`,
        [
          `for p in ${basyx} ${connectors} ${sharedInfra}; do`,
          `l=$(aws cloudformation list-stacks --query "StackSummaries[?StackStatus!='DELETE_COMPLETE' && starts_with(StackName, '$p')].[StackName,StackStatus]" --output text) || exit 1;`,
          `d=$(printf '%s\\n' "$l" | while read -r s status; do`,
          `[ -n "$s" ] || continue;`,
          `case "$KEEP" in *" $s "*) [ "$status" = ROLLBACK_COMPLETE ] || continue;; esac;`,
          `echo "Deleting $s ($status)" >&2;`,
          `aws cloudformation delete-stack --stack-name "$s" && echo "$s" || exit 1;`,
          `done) || exit 1;`,
          `for s in $d; do aws cloudformation wait stack-delete-complete --stack-name "$s" || exit 1; done;`,
          `done`,
        ].join(" "),
      ],
      rolePolicyStatements: [
        new PolicyStatement({
          effect: Effect.ALLOW,
          // The action has no resource-level permissions.
          actions: ["cloudformation:ListStacks"],
          resources: ["*"],
        }),
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: [
            "cloudformation:DeleteStack",
            "cloudformation:DescribeStacks",
          ],
          resources: [
            this.stackArn(`${connectors}*`),
            this.stackArn(`${basyx}*`),
            this.stackArn(sharedInfra),
          ],
        }),
      ],
    });
  }
}
