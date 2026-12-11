// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { Construct } from "constructs";
import { RemovalPolicy } from "aws-cdk-lib";
import {
  AttributeType,
  BillingMode,
  GlobalSecondaryIndexProps,
  Table,
  TableEncryption,
} from "aws-cdk-lib/aws-dynamodb";

// EDC single-table design: one table per connector, keyed by pk/sk with two GSIs.
const PARTITION_KEY = { name: "pk", type: AttributeType.STRING };
const SORT_KEY = { name: "sk", type: AttributeType.STRING };

const GSI_STATE: GlobalSecondaryIndexProps = {
  indexName: "gsi-state",
  partitionKey: { name: "gsiStatePk", type: AttributeType.STRING },
  sortKey: { name: "stateTimestamp", type: AttributeType.NUMBER },
};

const GSI_CORRELATION_ID: GlobalSecondaryIndexProps = {
  indexName: "gsi-correlationId",
  partitionKey: { name: "correlationId", type: AttributeType.STRING },
  sortKey: { name: "pk", type: AttributeType.STRING },
};

export interface EdcDdbProps {
  readonly removalPolicy: RemovalPolicy;
  readonly tableName: string;
}

export class EdcDdb extends Construct {
  readonly table: Table;

  constructor(scope: Construct, id: string, props: EdcDdbProps) {
    super(scope, id);

    this.table = new Table(this, "Table", {
      tableName: props.tableName,
      partitionKey: PARTITION_KEY,
      sortKey: SORT_KEY,
      billingMode: BillingMode.PAY_PER_REQUEST,
      encryption: TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: props.removalPolicy,
      timeToLiveAttribute: "ttl",
    });
    this.table.addGlobalSecondaryIndex(GSI_STATE);
    this.table.addGlobalSecondaryIndex(GSI_CORRELATION_ID);
  }
}
