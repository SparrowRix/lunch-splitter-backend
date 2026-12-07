import { ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Group } from '@prisma/client';
import type { Api } from 'grammy';
import { localizedError } from '../i18n';
import { PrismaService } from '../prisma';
import { TELEGRAM_API } from '../telegram/telegram.constants';
import { GroupsService } from './groups.service';

const IN_GROUP = new Set(['creator', 'administrator', 'member']);

/**
 * Пускает в группу только её участников. Кого бот ещё не видел в группе
 * (ни разу не писал), проверяет через getChatMember и сразу запоминает — так
 * Mini App пополняет состав группы.
 */
@Injectable()
export class GroupAccessService {
  private readonly logger = new Logger(GroupAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly groups: GroupsService,
    @Inject(TELEGRAM_API) private readonly api: Api | null,
  ) {}

  async assertMember(groupId: string, user: { userId: string; telegramId: number }): Promise<Group> {
    const group = isUuid(groupId) ? await this.prisma.group.findUnique({ where: { id: groupId } }) : null;
    if (!group) throw new NotFoundException(localizedError('GROUP_NOT_FOUND'));

    const membership = await this.prisma.groupMember.findUnique({
      where: { groupId_userId: { groupId, userId: user.userId } },
    });
    if (membership?.isGroupMember && membership.isActive) return group;

    if (await this.isInTelegramGroup(group, user.telegramId)) {
      await this.groups.addMember(group.id, user.userId);
      return group;
    }
    throw new ForbiddenException(localizedError('NOT_GROUP_MEMBER'));
  }

  private async isInTelegramGroup(group: Group, telegramId: number): Promise<boolean> {
    if (!this.api) return false;
    try {
      const member = await this.api.getChatMember(Number(group.telegramChatId), telegramId);
      return IN_GROUP.has(member.status) || (member.status === 'restricted' && member.is_member);
    } catch (error) {
      this.logger.warn(`getChatMember для «${group.title}» не удался: ${String(error)}`);
      return false;
    }
  }
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
