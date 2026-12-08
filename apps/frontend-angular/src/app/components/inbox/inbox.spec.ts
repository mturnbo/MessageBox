import { TestBed, ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { vi } from 'vitest';
import { of } from 'rxjs';

import { InboxComponent } from './inbox';
import { MessageService } from '../../core/services/message.service';
import { AuthService } from '../../core/services/auth.service';
import { UserService } from '../../core/services/user.service';
import { NotificationService } from '../../core/services/notification.service';
import { Message } from '../../models/message.model';
import { AuthUser, User } from '../../models/user.model';

const now = new Date().toISOString();

/** AuthUser returned by authService.currentUser() */
const mockAuthUser: AuthUser = { username: 'alice', token: 'tok', userId: 1 };

/** Full User record returned by userService.getUserById() */
const mockCurrentUser: User = {
  id: 1,
  username: 'alice',
  email: 'alice@example.com',
  firstName: 'Alice',
  lastName: 'Smith',
};

const mockSender: User = {
  id: 2,
  username: 'bob',
  email: 'bob@example.com',
  firstName: 'Bob',
  lastName: 'Jones',
};

const mockMessages: Message[] = [
  {
    id: 1,
    senderId: 2,
    recipientId: 1,
    senderName: 'Bob Jones',
    recipientName: 'Alice Smith',
    subject: 'Hello',
    body: 'Hi there',
    sentAt: now,
    readAt: undefined,
  },
  {
    id: 2,
    senderId: 2,
    recipientId: 1,
    senderName: 'Bob Jones',
    recipientName: 'Alice Smith',
    subject: 'Meeting',
    body: 'Meeting at 3pm',
    sentAt: now,
    readAt: now, // already read
  },
];

describe('InboxComponent', () => {
  let component: InboxComponent;
  let fixture: ComponentFixture<InboxComponent>;
  let messageService: MessageService;
  let userService: UserService;
  let notificationService: NotificationService;
  let authService: AuthService;

  async function createComponent() {
    await TestBed.configureTestingModule({
      imports: [InboxComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
        provideNoopAnimations(),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(InboxComponent);
    component = fixture.componentInstance;
    messageService = TestBed.inject(MessageService);
    userService = TestBed.inject(UserService);
    notificationService = TestBed.inject(NotificationService);
    authService = TestBed.inject(AuthService);
  }

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  /**
   * Wait for all pending microtasks to flush before asserting on component state.
   * fixture.whenStable() alone doesn't wait for arbitrary Promise chains
   * in Vitest's jsdom environment, so we defer to the next event-loop tick.
   */
  async function flushAsync(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
  }

  /** Set up default service spies for a logged-in user with messages. */
  function setupDefaultSpies(messages = mockMessages, unreadTotal = 1) {
    vi.spyOn(authService, 'currentUser').mockReturnValue(
      mockAuthUser as ReturnType<typeof authService.currentUser>,
    );
    vi.spyOn(userService, 'getUserById').mockImplementation((id) => {
      if (id === 'alice' || id === 1) return of(mockCurrentUser);
      return of(mockSender);
    });
    vi.spyOn(messageService, 'getInbox').mockReturnValue(
      of({ messages, total: messages.length, unreadTotal, page: 1, limit: 10 }),
    );
    vi.spyOn(notificationService, 'startPolling').mockImplementation(() => {});
  }

  it('should create', async () => {
    await createComponent();
    vi.spyOn(authService, 'currentUser').mockReturnValue(
      null as ReturnType<typeof authService.currentUser>,
    );
    fixture.detectChanges();
    expect(component).toBeTruthy();
  });

  describe('message loading', () => {
    it('should render message list with correct sender names', async () => {
      await createComponent();
      setupDefaultSpies();

      fixture.detectChanges();
      await flushAsync();

      expect(component.messages().length).toBe(2);
      expect(component.messages()[0].senderName).toBe('Bob Jones');
    });

    it('should use sender names from the inbox response without looking up each sender', async () => {
      await createComponent();
      setupDefaultSpies();

      fixture.detectChanges();
      await flushAsync();

      // Only the logged-in user is looked up (by the inbox and its compose dialog), never a sender
      const lookups = vi.mocked(userService.getUserById).mock.calls.map(([id]) => id);
      expect(lookups.length).toBeGreaterThan(0);
      expect(lookups.every((id) => id === 'alice')).toBe(true);
    });

    it('should fall back to the sender id when the response has no sender name', async () => {
      await createComponent();
      setupDefaultSpies([{ ...mockMessages[0], senderName: undefined }]);

      fixture.detectChanges();
      await flushAsync();

      expect(component.messages()[0].senderName).toBe('User #2');
    });

    it('should show empty state when no messages', async () => {
      await createComponent();
      setupDefaultSpies([]);

      fixture.detectChanges();
      await flushAsync();

      expect(component.messages().length).toBe(0);
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.mb-inbox__empty')).toBeTruthy();
    });

    it('should set the badge from unreadTotal, not from the unread messages on this page', async () => {
      await createComponent();
      // 1 of the 2 mock messages on this page is unread, but the whole inbox has 7
      setupDefaultSpies(mockMessages, 7);
      const setUnreadSpy = vi.spyOn(notificationService, 'setInboxUnread');

      fixture.detectChanges();
      await flushAsync();

      expect(setUnreadSpy).toHaveBeenCalledWith(7);
    });
  });

  describe('openMessage', () => {
    it('should decrement inboxUnread when opening an unread message', async () => {
      await createComponent();
      setupDefaultSpies();
      vi.spyOn(messageService, 'markAsRead').mockReturnValue(of({ status: 'ok' }));

      fixture.detectChanges();
      await flushAsync();

      notificationService.setInboxUnread(3);
      const unreadMsg = mockMessages[0]; // readAt is undefined
      component.openMessage(unreadMsg);
      // markAsRead returns of({status:'ok'}) which resolves synchronously
      // but the subscription callback still runs as a microtask
      await flushAsync();

      expect(notificationService.inboxUnread()).toBe(2);
    });

    it('should NOT call markAsRead when message is already read', async () => {
      await createComponent();
      setupDefaultSpies();
      const markReadSpy = vi.spyOn(messageService, 'markAsRead');

      fixture.detectChanges();
      await flushAsync();

      const readMsg = mockMessages[1]; // readAt is set
      component.openMessage(readMsg);

      expect(markReadSpy).not.toHaveBeenCalled();
    });
  });

  describe('archiveMessage', () => {
    it('should remove message from list after archive', async () => {
      await createComponent();
      setupDefaultSpies();
      vi.spyOn(messageService, 'archiveMessage').mockReturnValue(of({ status: 'ok' }));

      fixture.detectChanges();
      await flushAsync();

      expect(component.messages().length).toBe(2);
      component.archiveMessage(mockMessages[0], new MouseEvent('click'));

      expect(component.messages().length).toBe(1);
      expect(component.messages()[0].id).toBe(2);
    });

    it('should go back a page and reload after archiving the last message on a later page', async () => {
      await createComponent();
      setupDefaultSpies([mockMessages[0]]);
      vi.spyOn(messageService, 'archiveMessage').mockReturnValue(of({ status: 'ok' }));
      component.page.set(2);

      fixture.detectChanges();
      await flushAsync();
      const getInbox = vi.mocked(messageService.getInbox);
      getInbox.mockClear();
      getInbox.mockReturnValue(
        of({ messages: [mockMessages[1]], total: 11, unreadTotal: 0, page: 1, limit: 10 }),
      );

      component.archiveMessage(mockMessages[0], new MouseEvent('click'));

      expect(component.page()).toBe(1);
      expect(getInbox).toHaveBeenCalledWith(1, 1, component.pageSize);
      expect(component.messages().map((m) => m.id)).toEqual([2]);
    });

    it('should stay on page 1 when archiving its last message', async () => {
      await createComponent();
      setupDefaultSpies([mockMessages[0]]);
      vi.spyOn(messageService, 'archiveMessage').mockReturnValue(of({ status: 'ok' }));

      fixture.detectChanges();
      await flushAsync();
      const getInbox = vi.mocked(messageService.getInbox);
      getInbox.mockClear();

      component.archiveMessage(mockMessages[0], new MouseEvent('click'));

      expect(component.page()).toBe(1);
      expect(getInbox).not.toHaveBeenCalled();
      expect(component.messages()).toEqual([]);
    });

    it('should not reload when messages remain on the page', async () => {
      await createComponent();
      setupDefaultSpies();
      vi.spyOn(messageService, 'archiveMessage').mockReturnValue(of({ status: 'ok' }));
      component.page.set(2);

      fixture.detectChanges();
      await flushAsync();
      const getInbox = vi.mocked(messageService.getInbox);
      getInbox.mockClear();

      component.archiveMessage(mockMessages[0], new MouseEvent('click'));

      expect(component.page()).toBe(2);
      expect(getInbox).not.toHaveBeenCalled();
    });
  });
});
