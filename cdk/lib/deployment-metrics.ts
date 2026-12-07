// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

const WHAT = {
  pipeline: "deployment pipeline",
  "shared-infra": "shared infrastructure",
  connector: "connector",
  basyx: "BaSyx services",
} as const;

/**
 * The stack description. The tracking code lets AWS count deployments of this
 * sample per stack kind; remove it to opt out (see the README). It carries no
 * deployment-specific value.
 */
export function stackDescription(kind: keyof typeof WHAT): string {
  return `Dataspace Connector on AWS: ${WHAT[kind]} (uksb-zztpcusg9e)(tag:${kind})`;
}
