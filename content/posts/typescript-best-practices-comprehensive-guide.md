---
title: "TypeScript Best Practices: A Comprehensive Guide to Type-Safe Development"
date: 2025-11-30T10:00:00Z
draft: false
description: "Write TypeScript that catches bugs before runtime: strict tsconfig settings, type system idioms, design patterns, generics, utility types and pitfalls to avoid."
categories: ["all", "engineering"]
tags: ["TypeScript", "JavaScript", "Design Patterns", "Best Practices", "Software Architecture", "Frontend"]
authors: ["yen"]
readTime: "21 min"
---

## 🎯 Introduction

> The code blocks were compiled with TypeScript 5.9 under the `tsconfig.json` below, with the unused-variable checks off. Each block stands on its own: names repeat between blocks, and `User` refers to the interface in the first type-system example unless a block declares its own.

TypeScript has revolutionized JavaScript development by bringing static typing and advanced tooling to the ecosystem. However, leveraging TypeScript's full potential requires understanding not just the syntax, but the principles and patterns that lead to maintainable, type-safe code.

This comprehensive guide explores TypeScript best practices across multiple dimensions:

- **Configuration & Setup**: Optimal compiler settings and project structure
- **Type System Mastery**: Leveraging TypeScript's powerful type system effectively
- **Code Style & Syntax**: Consistent, readable, and idiomatic TypeScript code
- **Design Patterns**: Applying proven patterns in a type-safe manner
- **Advanced Techniques**: Generics, utility types, and type transformations
- **Performance & Optimization**: Writing efficient TypeScript code
- **Testing & Quality**: Ensuring type safety extends to your test suite

> 💡 **Core Philosophy**: "TypeScript is not just JavaScript with types—it's a tool for designing robust APIs, catching bugs early, and enabling confident refactoring"

## 📋 TypeScript Configuration Best Practices

### 🔧 Essential tsconfig.json Settings

A properly configured `tsconfig.json` is the foundation of a type-safe TypeScript project.

#### 🛠️ Strict Configuration (Recommended)

```json
{
  "compilerOptions": {
    // Strict Type Checking
    "strict": true,                           // Enable all strict type checking options
    // "strict" already turns on the next seven; they are listed to show what it covers
    "noImplicitAny": true,                   // Raise error on expressions with implied 'any'
    "strictNullChecks": true,                // Enable strict null checks
    "strictFunctionTypes": true,             // Enable strict checking of function types
    "strictBindCallApply": true,             // Enable strict bind/call/apply methods
    "strictPropertyInitialization": true,     // Ensure properties are initialized
    "noImplicitThis": true,                  // Raise error on 'this' with implied 'any'
    "alwaysStrict": true,                    // Parse in strict mode and emit "use strict"

    // Additional Checks
    "noUnusedLocals": true,                  // Report errors on unused locals
    "noUnusedParameters": true,              // Report errors on unused parameters
    "noImplicitReturns": true,               // Report error when not all paths return value
    "noFallthroughCasesInSwitch": true,      // Report errors for fallthrough cases

    // Module Resolution
    "module": "ESNext",                      // Specify module code generation
    "moduleResolution": "bundler",           // For bundled apps; use "nodenext" (with "module": "nodenext") for Node.js. "node" (node10) is deprecated
    "resolveJsonModule": true,               // Include modules imported with .json
    "esModuleInterop": true,                 // Enable interop between CommonJS and ES Modules
    "allowSyntheticDefaultImports": true,    // Allow default imports from modules

    // Emit
    "target": "ES2020",                      // Specify ECMAScript target version
    "lib": ["ES2020", "DOM", "DOM.Iterable"], // Specify library files
    "outDir": "./dist",                      // Redirect output structure to directory
    "sourceMap": true,                       // Generate source maps
    "declaration": true,                     // Generate .d.ts files
    "declarationMap": true,                  // Generate sourcemap for .d.ts files
    "removeComments": false,                 // Keep comments in output

    // Interop Constraints
    "isolatedModules": true,                 // Ensure each file can be transpiled
    "allowJs": false,                        // Disallow JavaScript files
    "checkJs": false,                        // Don't check JavaScript files

    // Advanced
    "skipLibCheck": true,                    // Skip type checking of declaration files
    "forceConsistentCasingInFileNames": true, // Ensure consistent casing
    "incremental": true,                     // Enable incremental compilation
    "tsBuildInfoFile": "./dist/.tsbuildinfo" // Specify file for incremental info
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist", "**/*.spec.ts"]
}
```

#### 📊 Configuration Strategy by Project Type

```mermaid
graph TD
    A[Project Type] --> B[Library]
    A --> C[Application]
    A --> D[Monorepo]

    B --> B1[declaration: true]
    B --> B2[declarationMap: true]
    B --> B3[Remove comments: false]

    C --> C1[sourceMap: true]
    C --> C2[optimization flags]
    C --> C3[Runtime-specific lib]

    D --> D1[composite: true]
    D --> D2[Project references]
    D --> D3[Shared base config]

    style A fill:#ff6b6b
    style B fill:#4ecdc4
    style C fill:#feca57
    style D fill:#95e1d3
```

### 🏗️ Project Structure Best Practices

```
project-root/
├── src/
│   ├── types/           # Shared type definitions
│   │   ├── index.ts
│   │   └── models.ts
│   ├── utils/           # Utility functions
│   │   ├── validation.ts
│   │   └── formatting.ts
│   ├── services/        # Business logic
│   │   └── api.service.ts
│   ├── components/      # UI components (if applicable)
│   └── index.ts         # Main entry point
├── tests/
│   ├── unit/
│   └── integration/
├── tsconfig.json        # Base TypeScript config
├── tsconfig.build.json  # Production build config
└── package.json
```

## 🎨 Type System Best Practices

### ✅ Prefer Types Over Interfaces (When Appropriate)

```typescript
// ✅ GOOD: Use type for unions, intersections, and primitives
type Status = 'pending' | 'success' | 'error';
type ID = string | number;

type Point = {
  x: number;
  y: number;
};

// Intersection types
type ColoredPoint = Point & {
  color: string;
};

// ✅ GOOD: Use interface for object shapes that might be extended
interface User {
  id: string;
  name: string;
  email: string;
  address?: { city: string };
}

interface AdminUser extends User {
  permissions: string[];
}

// ❌ AVOID: Using interface for union types (not possible)
// interface Status = 'pending' | 'success' | 'error'; // Error!
```

**Key Differences:**

```typescript
// Type aliases can represent any type
type StringOrNumber = string | number;
type Tuple = [string, number];
type Callback = (data: string) => void;

// Interfaces are for object shapes and classes
interface Animal {
  name: string;
  makeSound(): void;
}

// Interfaces support declaration merging
interface PluginOptions {
  customProperty: string;
}

interface PluginOptions {
  anotherProperty: number;
}
// Both declarations merge into one: PluginOptions needs both properties.
// To extend a global such as Window from inside a module, wrap the interface
// in `declare global { ... }`; otherwise you declare a new, local type.
```

### 🔒 Embrace Strict Null Checks

```typescript
// ✅ GOOD: Explicit handling of null/undefined
function getUserName(user: User | null): string {
  if (user === null) {
    return 'Guest';
  }
  return user.name;
}

// ✅ GOOD: Optional chaining
function getAddressCity(user?: User): string | undefined {
  return user?.address?.city;
}

// ✅ GOOD: Nullish coalescing
function getDisplayName(user?: User): string {
  return user?.name ?? 'Anonymous';
}

// ❌ AVOID: Non-null assertion (use sparingly)
function processUserUnsafe(user: User | null) {
  console.log(user!.name); // Dangerous! Runtime error if null
}

// ✅ BETTER: Type guard
function processUser(user: User | null) {
  if (!user) {
    throw new Error('User cannot be null');
  }
  console.log(user.name); // Safe: TypeScript knows user is not null
}
```

### 🎯 Type Guards and Narrowing

```typescript
// ✅ GOOD: User-defined type guards
interface Dog {
  type: 'dog';
  bark(): void;
}

interface Cat {
  type: 'cat';
  meow(): void;
}

type Animal = Dog | Cat;

// Type predicate
function isDog(animal: Animal): animal is Dog {
  return animal.type === 'dog';
}

function handleAnimal(animal: Animal) {
  if (isDog(animal)) {
    animal.bark(); // TypeScript knows it's a Dog
  } else {
    animal.meow(); // TypeScript knows it's a Cat
  }
}

// ✅ GOOD: Discriminated unions
type Shape =
  | { kind: 'circle'; radius: number }
  | { kind: 'rectangle'; width: number; height: number }
  | { kind: 'square'; size: number };

function getArea(shape: Shape): number {
  switch (shape.kind) {
    case 'circle':
      return Math.PI * shape.radius ** 2;
    case 'rectangle':
      return shape.width * shape.height;
    case 'square':
      return shape.size ** 2;
    default: {
      // Exhaustiveness check: adding a shape without a case is a compile error here
      const unhandled: never = shape;
      throw new Error(`Unhandled shape: ${JSON.stringify(unhandled)}`);
    }
  }
}
```

### 🧩 Generics Best Practices

`MyReadonly` and `MyPartial` below show how the built-in `Readonly` and `Partial` work. In real code, use the built-ins.

```typescript
// ✅ GOOD: Generic function with constraints
function getProperty<T, K extends keyof T>(obj: T, key: K): T[K] {
  return obj[key];
}

const user = { name: 'John', age: 30 };
const name = getProperty(user, 'name'); // Type: string
const age = getProperty(user, 'age');   // Type: number

// ✅ GOOD: Generic interface with defaults
interface ApiResponse<T = unknown> {
  data: T;
  status: number;
  message: string;
}

const userResponse: ApiResponse<User> = {
  data: { id: '1', name: 'John', email: 'john@example.com' },
  status: 200,
  message: 'Success'
};

// ✅ GOOD: Conditional types
type Unwrap<T> = T extends Promise<infer U> ? U : T;

type A = Unwrap<Promise<string>>;  // string
type B = Unwrap<number>;           // number

// ✅ GOOD: Mapped types
type MyReadonly<T> = {
  readonly [P in keyof T]: T[P];
};

type MyPartial<T> = {
  [P in keyof T]?: T[P];
};

// ❌ AVOID: Overly complex generics
type ComplexGeneric<T extends Record<string, unknown>, K extends keyof T, V extends T[K]> = {
  [P in K]: V;
};

// ✅ BETTER: Break it down
type SimpleValue<T, K extends keyof T> = T[K];
```

## 💅 Code Style and Syntax Best Practices

### 📝 Naming Conventions

```typescript
// ✅ GOOD: Clear, descriptive names
// Interfaces and Types: PascalCase
interface UserProfile { bio: string; }
type RequestStatus = 'pending' | 'success' | 'error';

// Classes: PascalCase
class UserService { }

// Functions and variables: camelCase
function calculateTotal(prices: number[]): number {
  return prices.reduce((sum, price) => sum + price, 0);
}
const userName = 'John';

// Constants: UPPER_SNAKE_CASE
const MAX_RETRY_ATTEMPTS = 3;
const API_BASE_URL = 'https://api.example.com';

// Enums: PascalCase for enum, UPPER_CASE for members
enum HttpStatus {
  OK = 200,
  NOT_FOUND = 404,
  INTERNAL_SERVER_ERROR = 500
}

// Private members: prefix with underscore (optional)
class Counter {
  private _count = 0;

  increment(): number {
    return ++this._count;
  }
}

// Boolean variables: use is/has/should prefix
const isLoading = true;
const hasPermission = false;
const shouldRetry = true;
```

### 🎯 Function Best Practices

```typescript
// ✅ GOOD: Explicit return types
function calculatePrice(quantity: number, unitPrice: number): number {
  return quantity * unitPrice;
}

// ✅ GOOD: Use function overloads for different signatures
function createElement(tag: 'div'): HTMLDivElement;
function createElement(tag: 'span'): HTMLSpanElement;
function createElement(tag: string): HTMLElement;
function createElement(tag: string): HTMLElement {
  return document.createElement(tag);
}

// ✅ GOOD: Optional parameters come last
function greet(name: string, greeting?: string): string {
  return `${greeting ?? 'Hello'}, ${name}!`;
}

// ✅ GOOD: Use destructuring with types
interface UserOptions {
  name: string;
  age?: number;
  email?: string;
}

function withDefaults({ name, age = 18, email = '' }: UserOptions): Required<UserOptions> {
  return { name, age, email };
}

// ✅ GOOD: Arrow functions for callbacks
const numbers = [1, 2, 3, 4, 5];
const doubled = numbers.map((n) => n * 2);
const evenNumbers = numbers.filter((n) => n % 2 === 0);

// ❌ AVOID: Implicit any parameters
// @ts-expect-error Parameter 'data' implicitly has an 'any' type
function logUntyped(data) {
  console.log(data);
}

// ✅ GOOD: Typed parameters
function logTyped(data: unknown): void {
  console.log(data);
}
```

### 🏷️ Enum vs Union Types

```typescript
// ⚠️ AVOID in modern setups: const enum is inlined across files, which breaks
// under isolatedModules / verbatimModuleSyntax, per-file transpilers (esbuild,
// swc, Babel) and Node's built-in type stripping (erasableSyntaxOnly).
// Prefer a string-literal union or an `as const` object (both shown below).
const enum Direction {
  Up,
  Down,
  Left,
  Right
}

const direction: Direction = Direction.Up;

// ✅ GOOD: Use string literal unions for flexibility
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';

function request(url: string, method: HttpMethod): Promise<Response> {
  return fetch(url, { method });
}

// ✅ GOOD: Use as const for readonly literal types
const ROUTES = {
  HOME: '/',
  ABOUT: '/about',
  CONTACT: '/contact'
} as const;

type Route = typeof ROUTES[keyof typeof ROUTES]; // '/' | '/about' | '/contact'

// ❌ AVOID: Regular enums if string unions suffice
enum StatusEnum {
  Pending = 'PENDING',
  Success = 'SUCCESS',
  Error = 'ERROR'
}

// ✅ BETTER: String union
type Status = 'PENDING' | 'SUCCESS' | 'ERROR';
```

## 🏛️ Design Patterns in TypeScript

### 🏭 Singleton Pattern (Type-Safe)

```typescript
// ✅ GOOD: Type-safe singleton with private constructor
class DatabaseConnection {
  private static instance: DatabaseConnection;
  private connectionString: string;

  private constructor(connectionString: string) {
    this.connectionString = connectionString;
  }

  public static getInstance(connectionString?: string): DatabaseConnection {
    if (!DatabaseConnection.instance) {
      if (!connectionString) {
        throw new Error('Connection string required for first initialization');
      }
      DatabaseConnection.instance = new DatabaseConnection(connectionString);
    }
    return DatabaseConnection.instance;
  }

  // T is a promise by the caller, not a check: the compiler cannot verify
  // that the rows really have this shape.
  public async query<T>(sql: string): Promise<T[]> {
    console.log(`[${this.connectionString}] ${sql}`); // Implementation goes here
    return [];
  }
}

// Usage
const db = DatabaseConnection.getInstance('postgres://localhost:5432/mydb');
const users = await db.query<User>('SELECT * FROM users');
```

### 🏗️ Factory Pattern with Generics

```typescript
// ✅ GOOD: Generic factory pattern
interface Product {
  id: string;
  name: string;
  price: number;
}

interface Service {
  id: string;
  name: string;
  duration: number;
}

interface Factory<T> {
  create(data: Omit<T, 'id'>): T;
}

class ProductFactory implements Factory<Product> {
  private idCounter = 0;

  create(data: Omit<Product, 'id'>): Product {
    return {
      id: `product-${++this.idCounter}`,
      ...data
    };
  }
}

class ServiceFactory implements Factory<Service> {
  private idCounter = 0;

  create(data: Omit<Service, 'id'>): Service {
    return {
      id: `service-${++this.idCounter}`,
      ...data
    };
  }
}

// Usage
const productFactory = new ProductFactory();
const product = productFactory.create({ name: 'Laptop', price: 1200 });

const serviceFactory = new ServiceFactory();
const service = serviceFactory.create({ name: 'Consultation', duration: 60 });
```

### 🎭 Strategy Pattern with Type Safety

```typescript
// ✅ GOOD: Type-safe strategy pattern
interface PaymentStrategy {
  pay(amount: number): Promise<PaymentResult>;
}

interface PaymentResult {
  success: boolean;
  transactionId?: string;
  error?: string;
}

// Both strategies take a token issued by the payment provider. Card numbers and
// passwords must never reach your own code.
class CreditCardPayment implements PaymentStrategy {
  constructor(private paymentMethodToken: string) {}

  async pay(amount: number): Promise<PaymentResult> {
    // Implementation goes here
    return { success: true, transactionId: `cc-${this.paymentMethodToken}-${amount}` };
  }
}

class PayPalPayment implements PaymentStrategy {
  constructor(private orderId: string) {}

  async pay(amount: number): Promise<PaymentResult> {
    // Implementation goes here
    return { success: true, transactionId: `pp-${this.orderId}-${amount}` };
  }
}

class PaymentProcessor {
  constructor(private strategy: PaymentStrategy) {}

  setStrategy(strategy: PaymentStrategy): void {
    this.strategy = strategy;
  }

  async processPayment(amount: number): Promise<PaymentResult> {
    return this.strategy.pay(amount);
  }
}

// Usage
const processor = new PaymentProcessor(new CreditCardPayment('pm_token_from_provider'));
await processor.processPayment(100);

processor.setStrategy(new PayPalPayment('order_id_from_paypal'));
await processor.processPayment(50);
```

### 🔍 Observer Pattern with Strong Typing

```typescript
// ✅ GOOD: Type-safe observer pattern
type Observer<T> = (data: T) => void;

class Observable<T> {
  private observers: Set<Observer<T>> = new Set();

  subscribe(observer: Observer<T>): () => void {
    this.observers.add(observer);

    // Return unsubscribe function
    return () => {
      this.observers.delete(observer);
    };
  }

  notify(data: T): void {
    this.observers.forEach((observer) => observer(data));
  }
}

// Usage with specific types
interface UserEvent {
  type: 'login' | 'logout';
  userId: string;
  timestamp: number;
}

const userEvents = new Observable<UserEvent>();

const unsubscribe = userEvents.subscribe((event) => {
  console.log(`User ${event.userId} performed ${event.type}`);
});

userEvents.notify({
  type: 'login',
  userId: 'user-123',
  timestamp: Date.now()
});

unsubscribe(); // Clean up
```

## 🚀 Advanced TypeScript Techniques

### 🔧 Utility Types Mastery

```typescript
// ✅ GOOD: Leverage built-in utility types
interface User {
  id: string;
  name: string;
  email: string;
  password: string;
  role: 'admin' | 'user';
}

// Partial: All properties optional
type UserUpdate = Partial<User>;

// Pick: Select specific properties
type UserPublic = Pick<User, 'id' | 'name' | 'email'>;

// Omit: Exclude specific properties
type UserWithoutPassword = Omit<User, 'password'>;

// Required: All properties required
type UserRequired = Required<Partial<User>>;

// Readonly: All properties readonly
type UserImmutable = Readonly<User>;

// Record: Create object type with specific keys
type UserRoles = Record<string, 'admin' | 'user' | 'guest'>;

// ✅ GOOD: Custom utility types
type AnyFunction = (...args: never[]) => unknown;

// Functions are objects too, so without the first check a method would be
// mapped to an object type that can no longer be called
type DeepPartial<T> = T extends AnyFunction
  ? T
  : T extends object
    ? { [P in keyof T]?: DeepPartial<T[P]> }
    : T;

type DeepReadonly<T> = T extends AnyFunction
  ? T
  : T extends object
    ? { readonly [P in keyof T]: DeepReadonly<T[P]> }
    : T;

// Make specific keys optional
type OptionalKeys<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;

type UserOptionalEmail = OptionalKeys<User, 'email'>;

// Make specific keys required
type RequiredKeys<T, K extends keyof T> = T & Required<Pick<T, K>>;
```

### 🎨 Template Literal Types

```typescript
// ✅ GOOD: Template literal types for type-safe strings
type EventName = 'click' | 'focus' | 'blur';
type ElementId = 'button' | 'input' | 'form';

type ElementEvent = `${ElementId}:${EventName}`;
// Result: 'button:click' | 'button:focus' | 'button:blur' | 'input:click' | ...

// ✅ GOOD: Type-safe API routes
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
type ApiVersion = 'v1' | 'v2';
type Resource = 'users' | 'posts' | 'comments';

type ApiRoute = `/${ApiVersion}/${Resource}`;
type ApiEndpoint = `${HttpMethod} ${ApiRoute}`;

const endpoint: ApiEndpoint = 'GET /v1/users'; // Type-safe!

// ✅ GOOD: CSS-in-JS type safety
type CSSUnit = 'px' | 'em' | 'rem' | '%';
type Size = `${number}${CSSUnit}`;

interface Style {
  width: Size;
  height: Size;
  margin: Size;
}

const style: Style = {
  width: '100px',
  height: '50rem',
  margin: '10%'
};
```

### 🔐 Branded Types for Type Safety

```typescript
// ✅ GOOD: Branded types prevent mixing incompatible values
// __brand exists only in the type system; at runtime the value is a plain string
type Brand<K, T> = K & { readonly __brand: T };

interface Post {
  id: string;
  title: string;
}

type UserId = Brand<string, 'UserId'>;
type PostId = Brand<string, 'PostId'>;
type Email = Brand<string, 'Email'>;

// Factory functions for creating branded types
function createUserId(id: string): UserId {
  return id as UserId;
}

function createPostId(id: string): PostId {
  return id as PostId;
}

function createEmail(email: string): Email {
  if (!email.includes('@')) {
    throw new Error('Invalid email format');
  }
  return email as Email;
}

// Type-safe functions
declare function getUserById(userId: UserId): User | null;
declare function getPostById(postId: PostId): Post | null;

// Usage
const userId = createUserId('user-123');
const postId = createPostId('post-456');

getUserById(userId); // ✅ OK
// ❌ Argument of type 'PostId' is not assignable to parameter of type 'UserId'
// @ts-expect-error
getUserById(postId);
```

### 🧪 Conditional Types and Inference

`ReturnType`, `Parameters` and `Awaited` are built in. The `My…` versions below show how `infer` makes them work; in real code, use the built-ins.

```typescript
// ✅ GOOD: Extract return type
type MyReturnType<T> = T extends (...args: any[]) => infer R ? R : never;

function getUser(): User {
  return { id: '1', name: 'John', email: 'john@example.com' };
}

type UserType = MyReturnType<typeof getUser>; // User

// ✅ GOOD: Extract array element type
type ArrayElement<T> = T extends (infer E)[] ? E : never;

type StringArray = string[];
type Item = ArrayElement<StringArray>; // string

// ✅ GOOD: Flatten promise types
type MyAwaited<T> = T extends Promise<infer U> ? MyAwaited<U> : T;

type NestedPromise = Promise<Promise<User>>;
type FlattenedUser = MyAwaited<NestedPromise>; // User

// ✅ GOOD: Function parameter types
type MyParameters<T> = T extends (...args: infer P) => any ? P : never;

declare function createUser(name: string, age: number, email: string): User;

type CreateUserParams = MyParameters<typeof createUser>; // [name: string, age: number, email: string]
```

## 🧪 Testing Best Practices

### ✅ Type-Safe Test Setup

```typescript
import { describe, expect, it, jest } from '@jest/globals';

interface User {
  id: string;
  name: string;
  email: string;
  age: number;
}

interface UserService {
  getUser(id: string): Promise<User>;
  updateUser(id: string, data: Partial<User>): Promise<User>;
}

// The code under test (normally imported)
async function buildGreeting(service: UserService, id: string): Promise<string> {
  const user = await service.getUser(id);
  return `Hello, ${user.name}!`;
}

// ✅ GOOD: Type-safe test data factory. A new required field in User breaks
// this one function, not every test.
function createMockUser(overrides: Partial<User> = {}): User {
  return {
    id: 'test-id',
    name: 'Test User',
    email: 'test@example.com',
    age: 25,
    ...overrides
  };
}

// ✅ GOOD: Type-safe mocks with Jest
function createMockUserService(): jest.Mocked<UserService> {
  return { getUser: jest.fn<UserService['getUser']>(), updateUser: jest.fn<UserService['updateUser']>() };
}

describe('buildGreeting', () => {
  it('greets the user by name', async () => {
    const service = createMockUserService();
    // mockResolvedValue only accepts a complete User
    service.getUser.mockResolvedValue(createMockUser({ name: 'Ada' }));

    // Test your own code against the mock, never the mock itself
    await expect(buildGreeting(service, '123')).resolves.toBe('Hello, Ada!');
    expect(service.getUser).toHaveBeenCalledWith('123');
  });
});
```

## ⚡ Performance and Optimization

### 🎯 Compile-Time Performance

Complicated types cost time in the compiler and in your editor. Measure before you rewrite anything: `npx tsc --noEmit --extendedDiagnostics` shows where the time goes, and `npx tsc --noEmit --generateTrace trace` records which types are expensive. The [TypeScript performance guide](https://github.com/microsoft/TypeScript/wiki/Performance) recommends two habits that cost nothing:

```typescript
interface Entity { id: string; }
interface Timestamped { createdAt: Date; }

// ❌ SLOWER to check: intersections are merged again on every comparison
type ArticleSlow = Entity & Timestamped & { title: string };

// ✅ FASTER: an interface is one flat, cached object type
interface Article extends Entity, Timestamped {
  title: string;
}

// ✅ FASTER: with an explicit return type the compiler does not have to infer
// a large type and write it into the .d.ts file
export function findArticles(all: Article[], title: string): Article[] {
  return all.filter((article) => article.title === title);
}
```

### 🚀 Types Do Not Exist at Runtime

Type annotations, interfaces, `as` and `as const` are erased when the code is compiled. They never make the program faster, and they never check anything while it runs.

```typescript
// `as const` changes only the type, to literal and readonly properties.
// The emitted JavaScript is a normal, mutable object; use Object.freeze to lock it.
const config = {
  apiUrl: 'https://api.example.com',
  timeout: 5000,
  retries: 3
} as const;

// Type is: { readonly apiUrl: "https://api.example.com"; readonly timeout: 5000; readonly retries: 3 }

// ✅ GOOD: A runtime check that the compiler also understands
function processData(data: unknown): string {
  if (typeof data === 'string') {
    return data.toUpperCase();
  }
  return String(data);
}

// ❌ AVOID: The assertion checks nothing, so null throws a TypeError here
function processUnsafe(value: unknown): string {
  return (value as any).toString();
}
```

## 🚨 Common Pitfalls and How to Avoid Them

### ⚠️ Pitfall 1: Type Assertions vs Type Guards

```typescript
// ❌ BAD: Unsafe type assertion
function processUserUnsafe(data: unknown) {
  const user = data as User; // No runtime check!
  console.log(user.name.toUpperCase()); // May crash
}

// ✅ GOOD: Type guard with validation
function isUser(data: unknown): data is User {
  return (
    typeof data === 'object' &&
    data !== null &&
    'id' in data && typeof data.id === 'string' &&
    'name' in data && typeof data.name === 'string' &&
    'email' in data && typeof data.email === 'string'
  );
}

function processUser(data: unknown) {
  if (!isUser(data)) {
    throw new Error('Invalid user data');
  }
  console.log(data.name.toUpperCase()); // Safe: name was checked to be a string
}
```

The compiler trusts a type guard completely. A guard that only tests `'name' in data` would accept `{ name: 42 }` and move the crash to a later line. For larger objects, a schema library such as Zod derives the check and the type from one definition.

### ⚠️ Pitfall 2: Any vs Unknown

```typescript
// ❌ BAD: Using 'any' loses type safety
function describeAny(data: any): string {
  return data.toString(); // No type checking
}

// ✅ GOOD: Use 'unknown' and narrow the type
function describe(data: unknown): string {
  if (typeof data === 'string') {
    return data;
  }
  if (typeof data === 'number') {
    return String(data);
  }
  throw new Error('Unsupported data type');
}
```

### ⚠️ Pitfall 3: Optional vs Undefined

```typescript
// By default these two mean the same thing. With "exactOptionalPropertyTypes"
// (not part of "strict") email may be left out but not set to undefined.
interface Contact {
  name?: string | undefined;
  email?: string;
}

// ✅ GOOD: Be explicit about intent
interface Config {
  timeout?: number;        // Can be omitted
  retries: number | undefined; // Must be provided, can be undefined
}

const config1: Config = { retries: undefined }; // ✅ OK
const config2: Config = { retries: 3 }; // ✅ OK
// @ts-expect-error ❌ Property 'retries' is missing
const config3: Config = {};
```

### ⚠️ Pitfall 4: Array Methods and Type Narrowing

Since TypeScript 5.5 the compiler infers a type predicate for simple callbacks, so `filter` narrows on its own. Before 5.5 the first example returned `(string | null)[]`.

```typescript
const values: (string | null)[] = ['a', null, 'b', null];

// ✅ TypeScript 5.5+: Type is string[]
const strings = values.filter(v => v !== null);

// ❌ No predicate can be inferred here: `false` does not mean "null",
// it could also mean "empty string". Type is still (string | null)[]
const nonEmpty = values.filter(v => !!v);

// ✅ GOOD: State the predicate yourself, on any version
function isNonEmpty(value: string | null): value is string {
  return value !== null && value !== '';
}

const nonEmptyStrings = values.filter(isNonEmpty); // Type is string[]
```

## 📚 Summary and Quick Reference

### 🎯 Key Principles

1. **Enable Strict Mode**: Always use `"strict": true` in tsconfig.json
2. **Prefer Type Safety**: Choose `unknown` over `any`, use type guards instead of assertions
3. **Leverage the Type System**: Use discriminated unions, branded types, and utility types
4. **Be Explicit**: Add return types to functions, use const assertions
5. **Design for Maintainability**: Use clear naming, consistent patterns, and proper structure

### 🛠️ Essential Commands

```bash
# Initialize TypeScript project
npm init -y
npm install -D typescript @types/node

# Create tsconfig.json
npx tsc --init --strict

# Type check without emitting
npx tsc --noEmit

# Watch mode
npx tsc --watch

# Build project
npx tsc

# Run TypeScript directly (development)
npx tsx src/index.ts
```

### 📖 Recommended Tools

```json
{
  "devDependencies": {
    "@eslint/js": "^9.0.0",
    "@jest/globals": "^30.0.0",
    "@types/node": "^22.0.0",
    "eslint": "^9.0.0",
    "jest": "^30.0.0",
    "prettier": "^3.0.0",
    "ts-jest": "^29.4.0",
    "tsx": "^4.0.0",
    "typescript": "^5.9.0",
    "typescript-eslint": "^8.0.0"
  }
}
```

Newer major versions of TypeScript and ESLint exist. Check the peer dependencies before you upgrade: `ts-jest` 29 does not accept TypeScript 7.

### 🎨 ESLint Configuration for TypeScript

ESLint 9 uses the flat config format. The older `.eslintrc` files belong to ESLint 8, which reached end of life in 2024.

```javascript
// eslint.config.mjs
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'eslint.config.mjs'] },
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked, // rules that need type information
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
    },
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'warn',
      '@typescript-eslint/no-non-null-assertion': 'warn'
    }
  }
);
```

## 🎓 Further Learning Resources

- **Official Documentation**: [TypeScript Handbook](https://www.typescriptlang.org/docs/handbook/intro.html)
- **Advanced Types**: [TypeScript Deep Dive](https://basarat.gitbook.io/typescript/)
- **Type Challenges**: [type-challenges](https://github.com/type-challenges/type-challenges)
- **Style Guide**: [Google TypeScript Style Guide](https://google.github.io/styleguide/tsguide.html)

## 🎯 Conclusion

TypeScript is a powerful tool that, when used correctly, dramatically improves code quality, maintainability, and developer experience. By following these best practices, you'll write type-safe code that catches bugs early, enables confident refactoring, and scales with your application's growth.

Remember: **TypeScript is not just about adding types—it's about designing better APIs, expressing intent clearly, and leveraging the compiler as a powerful ally in your development workflow.**

---

**Related Posts:**
- [Essential Design Patterns in Java: A Comprehensive Guide](/posts/essential-design-patterns-java-comprehensive-guide/)
- [Java Concurrency Deep Dive: Runnable and Callable Patterns](/posts/java-concurrency-deep-dive-runnable-callable-patterns-part2/)
- [Building Advanced MCP Servers with Claude Code - Part 2](/posts/building-advanced-mcp-servers-claude-code-part2/)

