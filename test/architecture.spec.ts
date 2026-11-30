import 'reflect-metadata';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { PATTERN_METADATA } from '@nestjs/microservices/constants';
import { MetadataScanner } from '@nestjs/core';
import { RESERVED_KEYS } from '@lib-infrastructure/gateway-rpc';
import {
  findHandlersMissingInput,
  parseGatewayInput,
} from '@lib-infrastructure/gateway-rpc/worker';
import { getMetadataStorage } from 'class-validator';
import { AppModule } from '../src/app.module';
import { IdentityController } from '../src/presentation/tcp/identity.controller';
import { IdentityTcpModule } from '../src/presentation/tcp/identity-tcp.module';
import { CreateUserInput } from '../src/presentation/tcp/dto/create-user.input';
import { GetUserInput } from '../src/presentation/tcp/dto/get-user.input';
import { ListDirectoryInput } from '../src/presentation/tcp/dto/list-directory.input';
import { ListUsersInput } from '../src/presentation/tcp/dto/list-users.input';
import { SendPasswordResetInput } from '../src/presentation/tcp/dto/send-password-reset.input';
import { SetUserStatusInput } from '../src/presentation/tcp/dto/set-user-status.input';
import { UpdateMyProfileInput } from '../src/presentation/tcp/dto/update-my-profile.input';
import { UpdateUserInput } from '../src/presentation/tcp/dto/update-user.input';

const src = path.resolve(__dirname, '../src');
const presentationDir = path.join(src, 'presentation') + path.sep;
type CoreLayer = 'domain' | 'application';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(path.join(dir, entry.name))
      : entry.name.endsWith('.ts')
        ? [path.join(dir, entry.name)]
        : [],
  );
}

// Include type-only dependencies and re-exports: emitted JavaScript alone cannot enforce DIP.
function dependencies(source: string): string[] {
  const ast = ts.createSourceFile(
    'module.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const modules: string[] = [];
  const add = (node: ts.Node) => {
    modules.push(
      ts.isStringLiteralLike(node) ? node.text : '<computed module>',
    );
  };
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier
    ) {
      add(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression
    ) {
      add(node.moduleReference.expression);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument)
    ) {
      add(node.argument.literal);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) &&
          node.expression.text === 'require'))
    ) {
      if (node.arguments[0]) add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return modules;
}

function violations(layer: CoreLayer, file: string, source: string): string[] {
  const allowed = layer === 'domain' ? ['domain'] : ['domain', 'application'];
  return dependencies(source).filter((module) => {
    if (!module.startsWith('.')) return true;
    const resolved = path.resolve(path.dirname(file), module);
    return !allowed.some((name) =>
      resolved.startsWith(path.join(src, name) + path.sep),
    );
  });
}

function gatewayRpcViolations(file: string, source: string): string[] {
  if (file.startsWith(presentationDir)) return [];
  return dependencies(source).filter(
    (module) =>
      module === '@lib-infrastructure/gateway-rpc' ||
      module.startsWith('@lib-infrastructure/gateway-rpc/'),
  );
}

it.each<CoreLayer>(['domain', 'application'])(
  '%s and its unit tests depend only on permitted inner layers',
  (layer) => {
    for (const file of files(path.join(src, layer))) {
      expect({
        file: path.relative(src, file),
        forbiddenDependencies: violations(
          layer,
          file,
          readFileSync(file, 'utf8'),
        ),
      }).toEqual({
        file: path.relative(src, file),
        forbiddenDependencies: [],
      });
    }
  },
);

describe('gateway-rpc presentation boundary and handler coverage', () => {
  const inputDtos: (new () => object)[] = [
    CreateUserInput,
    ListUsersInput,
    ListDirectoryInput,
    GetUserInput,
    UpdateUserInput,
    SetUserStatusInput,
    SendPasswordResetInput,
    UpdateMyProfileInput,
  ];

  it('allows @lib-infrastructure/gateway-rpc imports only in src/presentation', () => {
    for (const file of files(src)) {
      expect({
        file: path.relative(src, file),
        forbiddenGatewayRpcImports: gatewayRpcViolations(
          file,
          readFileSync(file, 'utf8'),
        ),
      }).toEqual({
        file: path.relative(src, file),
        forbiddenGatewayRpcImports: [],
      });
    }
  });

  it.each([
    "import { GatewayRpcModule } from '@lib-infrastructure/gateway-rpc/worker';",
    "import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';",
    "export { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';",
    "const rpc = require('@lib-infrastructure/gateway-rpc/worker');",
    "const rpc = import('@lib-infrastructure/gateway-rpc');",
  ])('flags gateway-rpc imports outside presentation: %s', (source) => {
    expect(
      gatewayRpcViolations(path.join(src, 'app.module.ts'), source),
    ).toHaveLength(1);
    expect(
      gatewayRpcViolations(
        path.join(src, 'infrastructure/keycloak/example.ts'),
        source,
      ),
    ).toHaveLength(1);
    expect(
      gatewayRpcViolations(
        path.join(src, 'presentation/tcp/example.ts'),
        source,
      ),
    ).toEqual([]);
  });

  it('covers every IdentityController MessagePattern handler with GatewayInput or NoInput', () => {
    expect(findHandlersMissingInput([IdentityController])).toEqual([]);

    const scanner = new MetadataScanner();
    const patterns = scanner
      .getAllMethodNames(IdentityController.prototype)
      .flatMap((name) => {
        const handler = (
          IdentityController.prototype as unknown as Record<string, object>
        )[name];
        const meta = Reflect.getMetadata(PATTERN_METADATA, handler) as
          | string[]
          | undefined;
        return meta ?? [];
      })
      .sort();

    expect(patterns).toEqual([
      'identity.directory.list',
      'identity.me.get',
      'identity.me.updateProfile',
      'identity.users.create',
      'identity.users.get',
      'identity.users.list',
      'identity.users.sendPasswordReset',
      'identity.users.setStatus',
      'identity.users.update',
    ]);
  });

  it('places all TCP input DTOs in presentation/tcp/dto as *Input with no reserved keys', () => {
    const dtoDir = path.join(src, 'presentation/tcp/dto');
    const dtoFiles = readdirSync(dtoDir)
      .filter(
        (name) =>
          name.endsWith('.ts') &&
          !name.endsWith('.spec.ts') &&
          name !== 'validators.ts',
      )
      .sort();

    expect(dtoFiles).toEqual([
      'create-user.input.ts',
      'get-user.input.ts',
      'list-directory.input.ts',
      'list-users.input.ts',
      'send-password-reset.input.ts',
      'set-user-status.input.ts',
      'update-my-profile.input.ts',
      'update-user.input.ts',
    ]);

    const reserved = new Set<string>(RESERVED_KEYS);
    const storage = getMetadataStorage();
    for (const dto of inputDtos) {
      expect(dto.name.endsWith('Input')).toBe(true);
      const metadatas = storage.getTargetValidationMetadatas(
        dto,
        '',
        false,
        false,
      );
      const declaredKeys = new Set([
        ...metadatas.map((item) => item.propertyName),
        ...Object.keys(new dto()),
      ]);
      expect([...declaredKeys].filter((key) => reserved.has(key))).toEqual([]);
      // Trigger assertDtoKeys via parseGatewayInput (ignores validation failure on empty input)
      try {
        parseGatewayInput(dto, {});
      } catch (error) {
        expect((error as Error).message).not.toMatch(/reserved keys/);
      }
    }
  });

  it('registers IdentityTcpModule (and GatewayRpcModule boot guard) in AppModule', () => {
    const appImports = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) ??
      []) as unknown[];
    expect(appImports).toContain(IdentityTcpModule);

    const tcpControllers = (Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      IdentityTcpModule,
    ) ?? []) as unknown[];
    expect(tcpControllers).toContain(IdentityController);
  });
});

describe('dependency boundary regression checks', () => {
  const file = path.join(src, 'application/example.ts');
  it.each([
    "import type { UserRepository } from '../infrastructure/repository';",
    "export type { UserRepository } from '../infrastructure/repository';",
    "export * from '../presentation/contracts';",
    "type Repository = import('../infrastructure/repository').UserRepository;",
    "const repository = import('../infrastructure/repository');",
    "const repository = require('../infrastructure/repository');",
    "import repository = require('../infrastructure/repository');",
    "import { Injectable } from '@nestjs/common';",
    "import type { Model } from 'mongoose';",
    'const repository = import(moduleName);',
  ])('rejects outer dependencies in %s', (source) => {
    expect(violations('application', file, source)).toHaveLength(1);
  });
  it('allows application-owned ports and domain models', () => {
    expect(
      violations(
        'application',
        file,
        `
      import type { UserRepositoryPort } from './ports/user-repository.port';
      import type { User } from '../domain/models/user';
    `,
      ),
    ).toEqual([]);
  });
  it('rejects application dependencies in domain', () => {
    expect(
      violations(
        'domain',
        path.join(src, 'domain/example.ts'),
        "import type { Port } from '../application/ports/port';",
      ),
    ).toEqual(['../application/ports/port']);
  });
});
