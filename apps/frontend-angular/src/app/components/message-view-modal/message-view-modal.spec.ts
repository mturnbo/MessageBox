import { TestBed, ComponentFixture } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { vi } from 'vitest';

import { MessageViewModalComponent } from './message-view-modal';
import { Message } from '../../models/message.model';

const unreadMessage: Message = {
  id: 1,
  senderId: 2,
  recipientId: 1,
  senderName: 'Bob Jones',
  subject: 'Lunch plans',
  body: 'Noon at the usual place?',
  sentAt: '2026-03-14T12:30:00Z',
  readAt: undefined,
};

describe('MessageViewModalComponent', () => {
  let component: MessageViewModalComponent;
  let fixture: ComponentFixture<MessageViewModalComponent>;

  async function render(message: Message | null) {
    await TestBed.configureTestingModule({
      imports: [MessageViewModalComponent],
      providers: [provideNoopAnimations()],
    }).compileComponents();

    fixture = TestBed.createComponent(MessageViewModalComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('visible', true);
    fixture.componentRef.setInput('message', message);
    fixture.detectChanges();
    await fixture.whenStable();
  }

  // PrimeNG renders the dialog into the document rather than the component host
  const text = () => document.body.textContent ?? '';
  const button = (label: string) =>
    Array.from(document.body.querySelectorAll('button')).find((b) =>
      b.textContent?.includes(label),
    ) as HTMLButtonElement;

  afterEach(() => {
    fixture?.destroy();
  });

  it('should show the subject, sender, date and body', async () => {
    await render(unreadMessage);

    expect(text()).toContain('Lunch plans');
    expect(text()).toContain('Bob Jones');
    expect(text()).toContain('User #2');
    expect(text()).toContain('Noon at the usual place?');
    expect(text()).toContain('2026');
  });

  it('should show the sender initial in the avatar', async () => {
    await render(unreadMessage);

    const avatar = document.body.querySelector('.mb-message-view__avatar');
    expect(avatar?.textContent?.trim()).toBe('B');
  });

  it('should mark an unread message as Unread', async () => {
    await render(unreadMessage);

    expect(text()).toContain('Unread');
  });

  it('should mark a read message as Read', async () => {
    await render({ ...unreadMessage, readAt: '2026-03-14T13:00:00Z' });

    expect(text()).toContain('Read');
    expect(text()).not.toContain('Unread');
  });

  it('should fall back when subject, body and sender name are missing', async () => {
    await render({ ...unreadMessage, subject: undefined, body: undefined, senderName: undefined });

    expect(text()).toContain('(no subject)');
    expect(text()).toContain('(empty message)');
    expect(text()).toContain('Unknown sender');
    expect(document.body.querySelector('.mb-message-view__avatar')?.textContent?.trim()).toBe('?');
  });

  it('should render no message details when there is no message', async () => {
    await render(null);

    expect(document.body.querySelector('.mb-message-view')).toBeNull();
    expect(text()).toContain('(no subject)');
  });

  it('should emit reply with the message when Reply is clicked', async () => {
    await render(unreadMessage);
    const replySpy = vi.fn();
    component.reply.subscribe(replySpy);

    button('Reply').click();

    expect(replySpy).toHaveBeenCalledWith(unreadMessage);
  });

  it('should hide Reply and the sender id when the sender was deleted', async () => {
    await render({ ...unreadMessage, senderId: null, senderName: 'Deleted user' });

    expect(text()).toContain('Deleted user');
    expect(text()).not.toContain('User #');
    expect(button('Reply')).toBeUndefined();
  });

  it('should not emit reply when there is no message', async () => {
    await render(null);
    const replySpy = vi.fn();
    component.reply.subscribe(replySpy);

    button('Reply').click();

    expect(replySpy).not.toHaveBeenCalled();
  });

  it('should emit close when Close is clicked', async () => {
    await render(unreadMessage);
    const closeSpy = vi.fn();
    component.close.subscribe(closeSpy);

    button('Close').click();

    expect(closeSpy).toHaveBeenCalled();
  });
});
