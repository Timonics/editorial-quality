import { NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { CurrentPrincipal } from '@timonics/auth-guard';
import { Args, Query, Resolver } from '@nestjs/graphql';
import type { Principal } from '../../auth/principal';
import { assertClientInTenant } from '../../client-configs/application/assert-client';
import { ClientRegistry } from '../../client-configs/application/client-registry.service';
import { runAsClient } from '../../client-configs/application/run-as-client';
import { GetWriterPersonaUseCase } from '../application/use-cases/get-writer-persona.use-case';
import { WriterPersonaType } from './graphql/writer-persona.type';

@Resolver(() => WriterPersonaType)
export class PersonaResolver {
  constructor(
    private readonly getWriterPersona: GetWriterPersonaUseCase,
    private readonly moduleRef: ModuleRef,
  ) {}

  @Query(() => WriterPersonaType, {
    description:
      "Compute a single writer's voice/persona from their real sampled article corpus — the input an LLM " +
      'drafting flow conditions on to write "as" that writer, read with the client\'s OWN Cerberus app ' +
      '(see the client-configs mutations). Distinct from EQ-CE-10\'s pairwise collapse ' +
      'check: this is a per-writer lookup, not a population-wide comparison, and returns raw (un-normalized) ' +
      'feature values plus a natural-language description. Throws WriterNotFoundError if no Author record ' +
      "matches writerSlug, WriterExcludedError if it's a known non-individual/non-editorial byline (see " +
      'writer-corpus.ts), or WriterInsufficientContentError if the writer has too few posts or too little ' +
      'real content to compute a reliable persona.',
  })
  async writerPersona(
    @Args('clientKey', { description: 'The client whose blog and Cerberus app to use, e.g. "acme".' })
    clientKey: string,
    @Args('writerSlug', { description: "The writer: a Calliope author id, or the author's name as a slug, e.g. \"jane-doe\"." })
    writerSlug: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<WriterPersonaType> {
    // The ClientRegistry is looked up lazily (like the other client-aware resolvers) so this module needs no edge to ClientConfigsModule.
    const registry = this.moduleRef.get(ClientRegistry, { strict: false });
    if (!registry) throw new NotFoundException(`Client "${clientKey}" is not configured`);
    await assertClientInTenant(registry, principal.orgId, clientKey);
    return runAsClient(this.moduleRef, clientKey, () => this.getWriterPersona.execute(writerSlug));
  }
}
