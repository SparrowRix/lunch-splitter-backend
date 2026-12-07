import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthUser, CurrentUser, TelegramAuthGuard } from '../auth';
import { CardsService, SavedCard } from '../bills';
import { localizedError } from '../i18n';
import { ZodPipe } from './schemas';

const addCardSchema = z.object({
  number: z.string().max(30),
  holder: z.string().trim().max(100).optional(),
  bank: z.string().trim().max(60).optional(),
  makePrimary: z.boolean().optional(),
});
type AddCardBody = z.infer<typeof addCardSchema>;

/** «Mening kartalarim» в Mini App: человек управляет только своими картами. */
@Controller('api/cards')
@UseGuards(TelegramAuthGuard)
export class CardsController {
  constructor(private readonly cards: CardsService) {}

  @Get()
  async list(@CurrentUser() auth: AuthUser): Promise<{ cards: SavedCard[] }> {
    return { cards: await this.cards.list(auth.userId) };
  }

  @Post()
  async add(
    @CurrentUser() auth: AuthUser,
    @Body(new ZodPipe(addCardSchema)) body: AddCardBody,
  ): Promise<{ cards: SavedCard[] }> {
    return { cards: await this.cards.add(auth.userId, body) };
  }

  @Put(':cardId/primary')
  @HttpCode(200)
  async setPrimary(
    @CurrentUser() auth: AuthUser,
    @Param('cardId', ParseUUIDPipe) cardId: string,
  ): Promise<{ cards: SavedCard[] }> {
    if (!(await this.cards.setPrimary(auth.userId, cardId))) throw new NotFoundException(localizedError('CARD_NOT_FOUND'));
    return { cards: await this.cards.list(auth.userId) };
  }

  @Delete(':cardId')
  async remove(
    @CurrentUser() auth: AuthUser,
    @Param('cardId', ParseUUIDPipe) cardId: string,
  ): Promise<{ cards: SavedCard[] }> {
    if (!(await this.cards.remove(auth.userId, cardId))) throw new NotFoundException(localizedError('CARD_NOT_FOUND'));
    return { cards: await this.cards.list(auth.userId) };
  }
}
