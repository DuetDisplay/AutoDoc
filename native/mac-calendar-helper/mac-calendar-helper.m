// mac-calendar-helper: reads macOS Calendar (EventKit) data for AutoDoc.
//
// Command-line contract:
//   mac-calendar-helper status
//   mac-calendar-helper request-access
//   mac-calendar-helper list-calendars
//   mac-calendar-helper events --start <epochMs> --end <epochMs> --max <n> --calendar <id> [--calendar <id> ...]
//
// Prints one JSON object on stdout and exits 0 whenever it could print JSON.
// Exit 2 means a usage error. stderr carries diagnostics only: never write event
// or calendar text there, because execFile errors carry stderr into the app logs.
//
// Built with ARC: -fobjc-arc, frameworks Foundation, EventKit, AppKit.

#import <AppKit/AppKit.h>  // NSColor, for calendar colour to hex
#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>

#include <errno.h>
#include <math.h>
#include <stdlib.h>

// Teams and Outlook bodies put the join link after long boilerplate, so keep plenty.
static const NSUInteger kMaxNotesLength = 32768;
static const NSUInteger kMaxLocationLength = 2048;
static const NSUInteger kMaxUrlLength = 2048;
static const int64_t kRequestAccessTimeoutSeconds = 170;

static const char *kUsage =
    "usage:\n"
    "  mac-calendar-helper status\n"
    "  mac-calendar-helper request-access\n"
    "  mac-calendar-helper list-calendars\n"
    "  mac-calendar-helper events --start <epochMs> --end <epochMs> --max <n> --calendar <id> "
    "[--calendar <id> ...]\n";

static int UsageError(const char *reason) {
  // `reason` is always a fixed string from this file, never user or event data.
  fprintf(stderr, "mac-calendar-helper: %s\n%s", reason, kUsage);
  return 2;
}

static NSString *AuthString(EKAuthorizationStatus s) {
  switch (s) {
    case EKAuthorizationStatusFullAccess:  // same value as the deprecated Authorized
      return @"full";
    case EKAuthorizationStatusWriteOnly:
      return @"write-only";
    case EKAuthorizationStatusDenied:
      return @"denied";
    case EKAuthorizationStatusRestricted:
      return @"restricted";
    case EKAuthorizationStatusNotDetermined:
    default:
      return @"not-determined";
  }
}

static NSString *EventStatusString(EKEventStatus s) {
  switch (s) {
    case EKEventStatusConfirmed:
      return @"confirmed";
    case EKEventStatusTentative:
      return @"tentative";
    case EKEventStatusCanceled:
      return @"canceled";
    case EKEventStatusNone:
    default:
      return @"none";
  }
}

// The attendee's answer. All eight EKParticipantStatus values are reported; the app decides
// what each means.
static NSString *ParticipantStatusString(EKParticipantStatus s) {
  switch (s) {
    case EKParticipantStatusPending:
      return @"pending";
    case EKParticipantStatusAccepted:
      return @"accepted";
    case EKParticipantStatusDeclined:
      return @"declined";
    case EKParticipantStatusTentative:
      return @"tentative";
    case EKParticipantStatusDelegated:
      return @"delegated";
    case EKParticipantStatusCompleted:
      return @"completed";
    case EKParticipantStatusInProcess:
      return @"inProcess";
    case EKParticipantStatusUnknown:
    default:
      return @"unknown";
  }
}

// True when `obj` can be written as JSON. isValidJSONObject only checks types, so also
// try the real serialization: a string holding a lone surrogate passes the type check
// but cannot be encoded as UTF-8.
static BOOL IsSerializable(id obj) {
  if (![NSJSONSerialization isValidJSONObject:obj]) return NO;
  @try {
    NSError *err = nil;
    return [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err] != nil;
  } @catch (NSException *e) {
    return NO;
  }
}

static int PrintJSON(NSDictionary *obj) {
  // NSJSONSerialization, not hand-rolled escaping: titles and notes can contain
  // control characters that mac-meeting-detector's jsonEscape() does not handle.
  NSData *data = nil;
  if ([NSJSONSerialization isValidJSONObject:obj]) {
    @try {
      NSError *err = nil;
      data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    } @catch (NSException *e) {
      data = nil;
    }
  }
  // Never echo the object or any event text to stderr.
  if (!data) {
    fprintf(stderr, "mac-calendar-helper: json serialization failed\n");
    return 1;
  }
  NSFileHandle *out = [NSFileHandle fileHandleWithStandardOutput];
  [out writeData:data];
  [out writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
  return 0;
}

static id OrNull(id v) { return v ?: [NSNull null]; }

// Cut to at most `max` UTF-16 units WITHOUT splitting a surrogate pair or composed
// character. A split pair makes NSJSONSerialization fail.
static NSString *Truncate(NSString *s, NSUInteger max) {
  if (s == nil || s.length <= max) return s;
  // The sequence holding index `max` is the first one that does not fit whole. It
  // starts at or before `max`, so cutting at its start keeps only complete sequences.
  NSRange r = [s rangeOfComposedCharacterSequenceAtIndex:max];
  return [s substringToIndex:r.location];
}

// Whole seconds × 1000, so event keys match Google and Microsoft Graph times.
static long long WholeSecondsMs(NSDate *d) { return llround(d.timeIntervalSince1970) * 1000LL; }

static NSString *HexColor(CGColorRef cg) {
  if (!cg) return nil;
  NSColor *c = [[NSColor colorWithCGColor:cg] colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
  if (!c) return nil;
  CGFloat components[3] = {c.redComponent, c.greenComponent, c.blueComponent};
  int bytes[3];
  for (int i = 0; i < 3; i++) {
    CGFloat v = components[i];
    if (!(v > 0)) v = 0;  // also catches NaN
    if (v > 1) v = 1;
    bytes[i] = (int)lround(v * 255);
  }
  return [NSString stringWithFormat:@"#%02x%02x%02x", bytes[0], bytes[1], bytes[2]];
}

// Address part of a mailto: URL, or nil for other schemes (urn:uuid, CalDAV principal paths).
static NSString *MailtoAddress(NSURL *url) {
  if (![url.scheme.lowercaseString isEqualToString:@"mailto"]) return nil;
  NSString *spec = url.resourceSpecifier;
  NSString *addr = spec.stringByRemovingPercentEncoding ?: spec;
  NSRange q = [addr rangeOfString:@"?"];
  if (q.location != NSNotFound) addr = [addr substringToIndex:q.location];
  addr = [addr stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  return addr.length > 0 ? addr : nil;
}

// Parses a whole base-10 integer. Rejects empty strings, trailing junk and overflow.
static BOOL ParseInt64(const char *text, long long *out) {
  if (text == NULL || *text == '\0') return NO;
  errno = 0;
  char *end = NULL;
  long long value = strtoll(text, &end, 10);
  if (errno != 0 || end == text || *end != '\0') return NO;
  *out = value;
  return YES;
}

// Local midnight at the end of an all-day event. EventKit reports the end of an
// all-day event as 23:59:59 on its last day; Google uses the next day's midnight
// (exclusive end), which calendar-time.ts parses as local midnight. Match Google.
static NSDate *AllDayEndDate(NSDate *start, NSDate *end) {
  NSCalendar *calendar = [NSCalendar currentCalendar];
  NSDate *endDayStart = [calendar startOfDayForDate:end];
  // Already exclusive (exactly midnight, after the start): keep it.
  if ([endDayStart isEqualToDate:end] && [end compare:start] == NSOrderedDescending) return end;
  return [calendar dateByAddingUnit:NSCalendarUnitDay value:1 toDate:endDayStart options:0] ?: end;
}

static NSDictionary *CalendarDictionary(EKCalendar *cal) {
  EKSource *source = cal.source;
  return @{
    @"id" : cal.calendarIdentifier,
    @"title" : cal.title ?: @"",
    @"color" : OrNull(HexColor(cal.CGColor)),
    @"type" : @(cal.type),
    @"sourceId" : OrNull(source.sourceIdentifier),
    @"sourceTitle" : OrNull(source.title),
    @"sourceType" : source ? @(source.sourceType) : [NSNull null],
    @"allowsContentModifications" : @(cal.allowsContentModifications),
    @"isSubscribed" : @(cal.isSubscribed)
  };
}

static NSArray<NSDictionary *> *AttendeeDictionaries(EKEvent *event) {
  NSMutableArray<NSDictionary *> *attendees = [NSMutableArray array];
  for (EKParticipant *participant in event.attendees ?: @[]) {
    NSString *email = MailtoAddress(participant.URL);
    if (!email) continue;
    NSString *name = participant.name.length > 0 ? participant.name : nil;
    [attendees addObject:@{
      @"email" : email,
      @"name" : OrNull(name),
      @"isCurrentUser" : @(participant.isCurrentUser),
      @"status" : ParticipantStatusString(participant.participantStatus)
    }];
  }
  return attendees;
}

// How many participants EventKit lists, before AttendeeDictionaries drops those without a mailto:
// address. Only the count: the app needs it to tell "nobody invited" from "invitees it cannot
// show".
static NSUInteger ParticipantCount(EKEvent *event) { return event.attendees.count; }

// The current user's own answer, taken over every participant (also those without a mailto:
// address). Nobody else's status leaves this process. NSNull when the user is not a participant.
static id CurrentUserStatus(EKEvent *event) {
  for (EKParticipant *participant in event.attendees ?: @[]) {
    if (participant.isCurrentUser) return ParticipantStatusString(participant.participantStatus);
  }
  return [NSNull null];
}

// The local calendar date of an all-day occurrence, as EventKit sees it in this process's
// time zone. The app keys all-day occurrences on it, so their IDs survive a time zone change.
static id OccurrenceDay(NSDate *occurrence) {
  if (!occurrence) return [NSNull null];
  // Gregorian in the local time zone, whatever calendar system the user prefers, so the
  // key stays the same if they change that setting.
  NSCalendar *gregorian = [[NSCalendar alloc] initWithCalendarIdentifier:NSCalendarIdentifierGregorian];
  gregorian.timeZone = [NSTimeZone localTimeZone];
  NSDateComponents *parts =
      [gregorian components:NSCalendarUnitYear | NSCalendarUnitMonth | NSCalendarUnitDay
                   fromDate:occurrence];
  return [NSString stringWithFormat:@"%04ld-%02ld-%02ld", (long)parts.year, (long)parts.month,
                                    (long)parts.day];
}

// Returns nil when the event cannot be represented; the caller counts it as skipped.
static NSDictionary *EventDictionary(EKEvent *event) {
  NSString *eventIdentifier = event.eventIdentifier;
  NSString *calendarId = event.calendar.calendarIdentifier;
  NSDate *start = event.startDate;
  NSDate *end = event.endDate;
  if (eventIdentifier.length == 0 || calendarId.length == 0 || !start || !end) return nil;

  BOOL isAllDay = event.isAllDay;
  NSDate *outputStart = isAllDay ? [[NSCalendar currentCalendar] startOfDayForDate:start] : start;
  NSDate *outputEnd = isAllDay ? AllDayEndDate(start, end) : end;
  NSDate *occurrence = event.occurrenceDate;
  EKCalendar *calendar = event.calendar;

  NSMutableDictionary *dict = [@{
    @"eventIdentifier" : eventIdentifier,
    @"externalIdentifier" : OrNull(event.calendarItemExternalIdentifier),
    @"calendarId" : calendarId,
    @"title" : event.title ?: @"",
    @"startMs" : @(WholeSecondsMs(outputStart)),
    @"endMs" : @(WholeSecondsMs(outputEnd)),
    @"occurrenceMs" : occurrence ? @(WholeSecondsMs(occurrence)) : [NSNull null],
    @"occurrenceDay" : isAllDay ? OccurrenceDay(occurrence ?: start) : [NSNull null],
    @"isAllDay" : @(isAllDay),
    @"isRecurring" : @(event.hasRecurrenceRules || event.isDetached),
    @"status" : EventStatusString(event.status),
    @"url" : OrNull(Truncate(event.URL.absoluteString, kMaxUrlLength)),
    @"location" : OrNull(Truncate(event.location, kMaxLocationLength)),
    @"notes" : OrNull(Truncate(event.notes, kMaxNotesLength)),
    @"attendees" : AttendeeDictionaries(event),
    @"attendeeCount" : @(ParticipantCount(event)),
    @"currentUserStatus" : CurrentUserStatus(event),
    @"organizerIsCurrentUser" : @(event.organizer.isCurrentUser),
    // What the app needs to tell the user's own calendars from a colleague's (see
    // CalendarDictionary for the meanings).
    @"calendarType" : @(calendar.type),
    @"calendarSourceType" : calendar.source ? @(calendar.source.sourceType) : [NSNull null],
    @"calendarIsSubscribed" : @(calendar.isSubscribed),
    @"calendarAllowsContentModifications" : @(calendar.allowsContentModifications)
  } mutableCopy];

  if (IsSerializable(dict)) return dict;

  // One bad string must not break every fetch while the event is in the window.
  // Drop the free-text fields and try again; skip the event if it is still invalid.
  dict[@"url"] = [NSNull null];
  dict[@"location"] = [NSNull null];
  dict[@"notes"] = [NSNull null];
  dict[@"attendees"] = @[];
  // Without the attendees the user's own answer is unknown, not "nobody invited".
  [dict removeObjectForKey:@"organizerIsCurrentUser"];
  if (IsSerializable(dict)) return dict;

  return nil;
}

static int RunStatus(void) {
  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  return PrintJSON(@{@"authorization" : AuthString(status)});
}

static int RunRequestAccess(void) {
  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  BOOL timedOut = NO;

  // Also ask when write-only ("Add Events Only"), so the user can upgrade to full access.
  // Denied and restricted are reported as they are; macOS will not prompt again for those.
  if (status == EKAuthorizationStatusNotDetermined || status == EKAuthorizationStatusWriteOnly) {
    EKEventStore *store = [[EKEventStore alloc] init];
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    [store requestFullAccessToEventsWithCompletion:^(BOOL granted, NSError *error) {
      (void)granted;
      if (error) {
        // Domain and code only: no user or event text.
        fprintf(stderr, "mac-calendar-helper: request-access error %s %ld\n",
                error.domain.UTF8String ?: "?", (long)error.code);
      }
      dispatch_semaphore_signal(sem);
    }];

    // The completion normally runs off the main thread. Still service the main run loop
    // while waiting, so a completion delivered on the main queue cannot deadlock us.
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:kRequestAccessTimeoutSeconds];
    while (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC)) != 0) {
      if ([deadline timeIntervalSinceNow] <= 0) {
        timedOut = YES;
        break;
      }
      CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0, true);
    }
    status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  }

  // timedOut: nobody answered the prompt in time, which is not the same as refusing.
  return PrintJSON(@{@"authorization" : AuthString(status), @"timedOut" : @(timedOut)});
}

static int RunListCalendars(void) {
  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  if (status != EKAuthorizationStatusFullAccess) {
    return PrintJSON(@{@"authorization" : AuthString(status)});
  }

  EKEventStore *store = [[EKEventStore alloc] init];
  NSMutableArray<NSDictionary *> *calendars = [NSMutableArray array];
  for (EKCalendar *cal in [store calendarsForEntityType:EKEntityTypeEvent]) {
    if (cal.calendarIdentifier.length == 0) continue;
    NSDictionary *dict = CalendarDictionary(cal);
    if (IsSerializable(dict)) [calendars addObject:dict];
  }
  return PrintJSON(@{@"authorization" : @"full", @"calendars" : calendars});
}

typedef struct {
  long long startMs;
  long long endMs;
  long long maxEvents;
} EventsWindow;

// Parses the arguments after `events`. Returns 0 on success, or the usage-error exit code.
static int ParseEventsArguments(int argc, const char *argv[], EventsWindow *window,
                                NSMutableSet<NSString *> *calendarIds) {
  BOOL haveStart = NO, haveEnd = NO, haveMax = NO;

  for (int i = 2; i < argc; i++) {
    const char *flag = argv[i];
    BOOL isStart = strcmp(flag, "--start") == 0;
    BOOL isEnd = strcmp(flag, "--end") == 0;
    BOOL isMax = strcmp(flag, "--max") == 0;
    BOOL isCalendar = strcmp(flag, "--calendar") == 0;
    if (!isStart && !isEnd && !isMax && !isCalendar) return UsageError("unknown events option");
    if (i + 1 >= argc) return UsageError("missing value for events option");
    const char *value = argv[++i];

    if (isCalendar) {
      if (*value == '\0') return UsageError("empty --calendar value");
      NSString *calendarId = [NSString stringWithUTF8String:value];
      if (!calendarId) return UsageError("--calendar value is not valid UTF-8");
      [calendarIds addObject:calendarId];
      continue;
    }

    long long parsed = 0;
    if (!ParseInt64(value, &parsed)) return UsageError("events option value must be an integer");
    if (isStart) {
      if (haveStart) return UsageError("--start given more than once");
      window->startMs = parsed;
      haveStart = YES;
    } else if (isEnd) {
      if (haveEnd) return UsageError("--end given more than once");
      window->endMs = parsed;
      haveEnd = YES;
    } else {
      if (haveMax) return UsageError("--max given more than once");
      window->maxEvents = parsed;
      haveMax = YES;
    }
  }

  if (!haveStart || !haveEnd || !haveMax) return UsageError("events needs --start, --end and --max");
  if (window->endMs <= window->startMs) return UsageError("--end must be after --start");
  if (window->maxEvents < 1) return UsageError("--max must be at least 1");
  if (calendarIds.count == 0) return UsageError("events needs at least one --calendar");
  return 0;
}

static int RunEvents(int argc, const char *argv[]) {
  EventsWindow window = {0, 0, 0};
  NSMutableSet<NSString *> *wantedIds = [NSMutableSet set];
  int usage = ParseEventsArguments(argc, argv, &window, wantedIds);
  if (usage != 0) return usage;

  EKAuthorizationStatus status = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
  if (status != EKAuthorizationStatusFullAccess) {
    return PrintJSON(@{@"authorization" : AuthString(status)});
  }

  EKEventStore *store = [[EKEventStore alloc] init];
  NSMutableArray<EKCalendar *> *calendars = [NSMutableArray array];
  for (EKCalendar *cal in [store calendarsForEntityType:EKEntityTypeEvent]) {
    if (cal.calendarIdentifier && [wantedIds containsObject:cal.calendarIdentifier]) {
      [calendars addObject:cal];
    }
  }

  // Chosen calendars that no longer exist (deleted, or re-identified by a full account resync).
  NSNumber *missing = @(wantedIds.count - calendars.count);

  // GUARD: an empty or nil calendars argument means ALL calendars in EventKit. Never pass it.
  if (calendars.count == 0) {
    return PrintJSON(@{
      @"authorization" : @"full",
      @"events" : @[],
      @"truncated" : @NO,
      @"skipped" : @0,
      @"missingCalendars" : missing
    });
  }

  NSDate *start = [NSDate dateWithTimeIntervalSince1970:(NSTimeInterval)window.startMs / 1000.0];
  NSDate *end = [NSDate dateWithTimeIntervalSince1970:(NSTimeInterval)window.endMs / 1000.0];
  NSPredicate *predicate = [store predicateForEventsWithStartDate:start endDate:end calendars:calendars];

  // EventKit expands recurring events itself: one EKEvent per occurrence in the window.
  NSArray<EKEvent *> *matches = [[store eventsMatchingPredicate:predicate]
      sortedArrayUsingSelector:@selector(compareStartDateWithEvent:)];

  NSMutableArray<NSDictionary *> *events = [NSMutableArray array];
  BOOL truncated = NO;
  NSUInteger skipped = 0;
  for (EKEvent *event in matches) {
    if ((long long)events.count >= window.maxEvents) {
      truncated = YES;
      break;
    }
    @autoreleasepool {
      NSDictionary *dict = EventDictionary(event);
      if (dict) {
        [events addObject:dict];
      } else {
        skipped++;
      }
    }
  }

  return PrintJSON(@{
    @"authorization" : @"full",
    @"events" : events,
    @"truncated" : @(truncated),
    @"skipped" : @(skipped),
    @"missingCalendars" : missing
  });
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 2) return UsageError("missing command");
    const char *cmd = argv[1];

    if (strcmp(cmd, "events") == 0) return RunEvents(argc, argv);

    BOOL isStatus = strcmp(cmd, "status") == 0;
    BOOL isRequestAccess = strcmp(cmd, "request-access") == 0;
    BOOL isListCalendars = strcmp(cmd, "list-calendars") == 0;
    if (!isStatus && !isRequestAccess && !isListCalendars) return UsageError("unknown command");
    if (argc > 2) return UsageError("this command takes no options");

    if (isStatus) return RunStatus();
    if (isRequestAccess) return RunRequestAccess();
    return RunListCalendars();
  }
}
