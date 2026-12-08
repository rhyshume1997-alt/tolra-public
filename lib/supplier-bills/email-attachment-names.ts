/** The names of an e-mail's attachments (read only, through the existing attachments route), for the bill suggestion. [] when they can't be read. */
export async function emailAttachmentNames(emailId: string): Promise<string[]> {
  try {
    const res = await fetch(`/api/mail/attachments?email=${encodeURIComponent(emailId)}`);
    if (!res.ok) return [];
    const list = await res.json() as { attachments?: Array<{ name?: string }> } | Array<{ name?: string }>;
    return (Array.isArray(list) ? list : list.attachments ?? []).map((a) => String(a.name ?? "")).filter(Boolean);
  } catch { return []; }
}
