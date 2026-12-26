import { Events, InteractionType, MessageFlags } from 'discord.js';
import { logMusicError, logger } from '../utils/logger.js';
import { createAutoDeleteInteraction } from '../utils/autoDelete.js';

export const name = Events.InteractionCreate;

export async function execute(interaction, client) {
  if (!interaction.isChatInputCommand() || interaction.type !== InteractionType.ApplicationCommand) {
    return;
  }

  const command = client.commands.get(interaction.commandName);
  if (!command) {
    return;
  }

  logger.info(`[Command] /${interaction.commandName} used by ${interaction.user.tag}`);

  const commandInteraction = createAutoDeleteInteraction(interaction, {
    responseMode: interaction.commandName === 'avatar' ? 'public' : undefined,
  });
  try {
    await command.execute(commandInteraction);
  } catch (error) {
    if (['play', 'pause', 'resume', 'skip', 'stop', 'queue', 'nowplaying', 'loop', 'shuffle'].includes(interaction.commandName)) {
      logMusicError(`Unhandled /${interaction.commandName} command error`, error);
    }
    logger.error(`Command /${interaction.commandName} failed: ${error instanceof Error ? error.message : String(error)}`);

    const response = {
      content: 'Có lỗi xảy ra khi chạy command này.',
      flags: MessageFlags.Ephemeral,
    };
    if (commandInteraction.deferred || commandInteraction.replied) {
      await commandInteraction.followUp(response);
    } else {
      await commandInteraction.reply(response);
    }
  }
}
